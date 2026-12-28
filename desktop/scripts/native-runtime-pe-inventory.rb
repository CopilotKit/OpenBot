# Lists every PE file in a Windows runtime tree with its Authenticode publisher and whether its
# signature carries a timestamp, for the committed publisher list
# (desktop/native-runtime-pe-publishers.json) and its review.
#
#   ruby native-runtime-pe-inventory.rb --tree DIR [--source TEXT]
#
# It reads the signature's structure only: the signer certificate's common name and its issuer's,
# whether that certificate is self-signed, and whether an Authenticode (1.2.840.113549.1.9.6) or
# RFC 3161 (1.3.6.1.4.1.311.3.3.1) timestamp is among the signer's unsigned attributes. A common
# name is only what the certificate says: anyone can make one that says "Python Software
# Foundation". So a self-signed signer is never listed as a publisher, and whether the chain leads
# to a trusted root, and the timestamp is valid, is the signing job's check, on Windows
# (desktop/scripts/verify-runtime-pe.ps1). It prints JSON: one entry per PE file, by path.
require "find"
require "json"
require "openssl"
require "optparse"

COUNTER_SIGNATURE = "1.2.840.113549.1.9.6"
RFC3161_TIMESTAMP = "1.3.6.1.4.1.311.3.3.1"
WIN_CERT_PKCS_SIGNED_DATA = 0x0002

options = {}
OptionParser.new do |opts|
    opts.on("--tree DIR") { |value| options[:tree] = value }
    opts.on("--source TEXT") { |value| options[:source] = value }
end.parse!(ARGV)
abort "Usage: ruby native-runtime-pe-inventory.rb --tree DIR [--source TEXT]" unless options[:tree]
tree = File.realpath(options[:tree])

# The Certificate Table (data directory 4) of a PE image: [offset, length], or nil when not a PE.
def certificate_table(bytes)
    return nil unless bytes.bytesize >= 64 && bytes.byteslice(0, 2) == "MZ"

    pe = bytes.byteslice(0x3c, 4).unpack1("V")
    return nil unless pe && bytes.byteslice(pe, 4) == "PE\0\0"

    optional = pe + 24
    magic = bytes.byteslice(optional, 2)&.unpack1("v")
    directories = case magic
    when 0x10b then optional + 96
    when 0x20b then optional + 112
    else return nil
    end
    entry = bytes.byteslice(directories + 4 * 8, 8)
    return [0, 0] unless entry && entry.bytesize == 8

    entry.unpack("VV")
end

# The attribute types among the unsigned attributes of each SignerInfo: ContentInfo [0] SignedData,
# whose last field is the SET of SignerInfo, each with its unsigned attributes as [1].
def unsigned_attribute_types(content_info)
    signed_data = content_info.value[1].value[0]
    signed_data.value.last.value.flat_map do |info|
        info.value.select { |field| field.tag_class == :CONTEXT_SPECIFIC && field.tag == 1 }
            .flat_map { |attributes| attributes.value.map { |attribute| attribute.value[0].oid } }
    end
end

def common_name(name)
    name.to_a.find { |key, _, _| key == "CN" }&.at(1)
end

def signature(bytes, offset, length)
    return { "signed" => false } if offset.zero? || length.zero?

    entry = bytes.byteslice(offset, length)
    # WIN_CERTIFICATE: dwLength (32 bits), wRevision and wCertificateType (16 bits each).
    size, _revision, type = entry.unpack("Vvv")
    return { "signed" => true, "problem" => "certificate entry is not PKCS#7 signed data" } unless
        type == WIN_CERT_PKCS_SIGNED_DATA && size <= length

    der = entry.byteslice(8, size - 8)
    # The entry is padded to 8 bytes: keep only the DER SEQUENCE itself.
    first = der.getbyte(1)
    header, body = first < 0x80 ? [2, first] : [2 + (first & 0x7f), der.byteslice(2, first & 0x7f).bytes.inject(0) { |sum, byte| sum * 256 + byte }]
    der = der.byteslice(0, header + body)
    pkcs7 = OpenSSL::PKCS7.new(der)
    signer = pkcs7.signers.first
    certificate = pkcs7.certificates.to_a.find do |cert|
        cert.serial == signer.serial && cert.issuer.to_s == signer.issuer.to_s
    end
    return { "signed" => true, "problem" => "the signer's certificate is not in the signature" } unless certificate

    found = unsigned_attribute_types(OpenSSL::ASN1.decode(der))
    {
        "signed" => true,
        "publisher" => common_name(certificate.subject),
        "issuer" => common_name(certificate.issuer),
        "self_signed" => certificate.subject.to_s == certificate.issuer.to_s && certificate.verify(certificate.public_key),
        "timestamped" => found.include?(COUNTER_SIGNATURE) || found.include?(RFC3161_TIMESTAMP),
    }
rescue OpenSSL::PKCS7::PKCS7Error, OpenSSL::ASN1::ASN1Error, ArgumentError, NoMethodError => error
    { "signed" => true, "problem" => "#{error.class}: #{error.message}" }
end

files = []
Find.find(tree) do |path|
    next unless File.lstat(path).file?

    bytes = File.binread(path)
    table = certificate_table(bytes)
    next unless table

    files << { "file" => path.delete_prefix("#{tree}/") }.merge(signature(bytes, *table))
end
files.sort_by! { |entry| entry["file"] }
publishers = files.select { |entry| entry["timestamped"] && entry["self_signed"] == false }
    .map { |entry| entry["publisher"] }.compact.uniq.sort
puts JSON.pretty_generate({
    "source" => options[:source],
    "pe_files" => files.size,
    "signed" => files.count { |entry| entry["signed"] },
    "signed_and_timestamped_publishers" => publishers,
    "files" => files,
})
