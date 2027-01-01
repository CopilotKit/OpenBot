# The PE lister over real PKCS#7 signatures made here: a common name is only what a certificate
# says, so a self-signed one claiming "Python Software Foundation" is never listed as that publisher,
# and a timestamp counts only as the signer's unsigned attribute, not as an OID found anywhere.
require "fileutils"
require "json"
require "open3"
require "openssl"
require "rbconfig"
require "tmpdir"

SCRIPT = File.join(__dir__, "native-runtime-pe-inventory.rb")
RFC3161_TIMESTAMP = "1.3.6.1.4.1.311.3.3.1"

def assert(condition, message)
    raise message unless condition
end

# A minimal PE32+ image with 16 data directories, then `body`.
def pe_image(body)
    dos = "MZ".b + ("\0" * 58).b + [0x40].pack("V")
    coff = [0x8664, 0, 0, 0, 0, 240, 0x22].pack("vvVVVvv")
    optional = ("\0" * 240).b
    optional[0, 2] = [0x20b].pack("v")
    optional[108, 4] = [16].pack("V")
    dos + "PE\0\0".b + coff + optional + body.b
end

# The image with `der` as its WIN_CERTIFICATE (PKCS#7 signed data), padded to 8 bytes, as signtool
# writes it.
def authenticode(bytes, der)
    signed = bytes.b.dup
    signed << ("\0" * ((8 - signed.bytesize % 8) % 8)).b
    offset = signed.bytesize
    blob = [8 + der.bytesize, 0x0200, 0x0002].pack("Vvv") + der.b
    blob << ("\0" * ((8 - blob.bytesize % 8) % 8)).b
    signed << blob
    optional = signed.unpack1("V", offset: 0x3c) + 24
    signed[optional + 112 + 4 * 8, 8] = [offset, blob.bytesize].pack("VV")
    signed
end

def certificate(subject, key, issuer: nil, issuer_key: key)
    cert = OpenSSL::X509::Certificate.new
    cert.version = 2
    cert.serial = rand(1 << 64)
    cert.subject = subject
    cert.issuer = issuer ? issuer.subject : subject
    cert.public_key = key
    cert.not_before = Time.now - 60
    cert.not_after = Time.now + 3600
    cert.sign(issuer_key, OpenSSL::Digest.new("SHA256"))
    cert
end

def name(*pairs)
    OpenSSL::X509::Name.new(pairs)
end

Dir.mktmpdir("pe-inventory-test-") do |root|
    tree = File.join(root, "tree")
    FileUtils.mkdir_p(tree)

    # Self-signed, its common name the Python Software Foundation's, the RFC 3161 OID in its subject.
    fake_key = OpenSSL::PKey::RSA.new(2048)
    fake = certificate(name(["CN", "Python Software Foundation"], [RFC3161_TIMESTAMP, "x"]), fake_key)
    signed = OpenSSL::PKCS7.sign(fake, fake_key, "program", [], OpenSSL::PKCS7::BINARY).to_der
    File.binwrite(File.join(tree, "self-signed.dll"), authenticode(pe_image("self signed\n"), signed))

    # A publisher certificate issued by a CA, both in the signature.
    ca_key = OpenSSL::PKey::RSA.new(2048)
    ca = certificate(name(["CN", "Fixture Code Signing CA"]), ca_key)
    leaf_key = OpenSSL::PKey::RSA.new(2048)
    leaf = certificate(name(["CN", "Fixture Publisher"]), leaf_key, issuer: ca, issuer_key: ca_key)
    chained = OpenSSL::PKCS7.sign(leaf, leaf_key, "program", [ca], OpenSSL::PKCS7::BINARY).to_der
    File.binwrite(File.join(tree, "chained.dll"), authenticode(pe_image("chained\n"), chained))

    File.binwrite(File.join(tree, "unsigned.exe"), pe_image("unsigned\n"))

    stdout, stderr, status = Open3.capture3(RbConfig.ruby, SCRIPT, "--tree", tree)
    assert(status.success?, "The lister failed: #{stderr}")
    listed = JSON.parse(stdout)
    files = listed.fetch("files").to_h { |entry| [entry.fetch("file"), entry] }

    fake_entry = files.fetch("self-signed.dll")
    assert(fake_entry["self_signed"] == true && fake_entry["timestamped"] == false,
        "A self-signed file was listed as #{fake_entry.inspect}")
    assert(!listed.fetch("signed_and_timestamped_publishers").include?("Python Software Foundation"),
        "A self-signed certificate's common name was listed as a publisher: #{listed['signed_and_timestamped_publishers']}")
    puts "PASS a self-signed file claiming a publisher's name is never listed as that publisher, nor timestamped"

    chained_entry = files.fetch("chained.dll")
    assert(chained_entry.slice("publisher", "issuer", "self_signed", "timestamped") ==
        { "publisher" => "Fixture Publisher", "issuer" => "Fixture Code Signing CA", "self_signed" => false, "timestamped" => false },
        "The CA-issued file was listed as #{chained_entry.inspect}")
    puts "PASS a CA-issued signer is listed with its issuer, and with no timestamp attribute it is not timestamped"

    assert(files.fetch("unsigned.exe") == { "file" => "unsigned.exe", "signed" => false } &&
        listed.fetch("pe_files") == 3 && listed.fetch("signed") == 2, "The counts are wrong: #{listed.inspect}")
    puts "PASS an unsigned file is listed unsigned"
end
puts "native-runtime-pe-inventory tests passed"
