package ai.openbot.webview

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class WebActivity : ComponentActivity() {
    private lateinit var web: WebView
    private val startUrl by lazy { Uri.parse(getString(R.string.openbot_web_url)) }
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() { web.goBack() }
    }

    private var selectedFiles: ValueCallback<Array<Uri>>? = null
    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        val files = if (result.resultCode == Activity.RESULT_OK && data != null) {
            val clip = data.clipData
            val uris = if (clip == null) listOfNotNull(data.data)
                else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
            uris.filter { it.scheme == "content" }.toTypedArray()
        } else null
        selectedFiles?.onReceiveValue(files)
        selectedFiles = null
    }

    private val capturePermissions = mapOf(
        PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO,
        PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA,
    )
    private var capture: PermissionRequest? = null
    private val requestCapture = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        capture?.let(::completeCapture)
        capture = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val root = FrameLayout(this)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val edges = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
            insets
        }
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)
        onBackPressedDispatcher.addCallback(this, back)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
        }
        web.webViewClient = object : WebViewClient() {
            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                view.post { back.isEnabled = view.canGoBack() }
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (uri.scheme == "http" || uri.scheme == "https") return false
                if (request.isForMainFrame && request.hasGesture() && uri.scheme in setOf("mailto", "tel")) {
                    val action = if (uri.scheme == "tel") Intent.ACTION_DIAL else Intent.ACTION_SENDTO
                    try { startActivity(Intent(action, uri)) } catch (_: ActivityNotFoundException) { }
                }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                selectedFiles?.onReceiveValue(null)
                selectedFiles = callback
                try {
                    val intent = params.createIntent().apply {
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                    }
                    pickFiles.launch(intent)
                } catch (_: ActivityNotFoundException) {
                    callback.onReceiveValue(null)
                    selectedFiles = null
                }
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                val origin = request.origin
                if (origin.scheme != "https" || startUrl.scheme != "https" || origin.host != startUrl.host ||
                    effectivePort(origin) != effectivePort(startUrl) || capture != null) {
                    request.deny()
                    return
                }
                val needed = request.resources.mapNotNull(capturePermissions::get)
                    .filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
                if (needed.isEmpty()) completeCapture(request)
                else {
                    capture = request
                    requestCapture.launch(needed.toTypedArray())
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (capture === request) capture = null
            }
        }
        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null)
            web.loadUrl(startUrl.toString())
        back.isEnabled = web.canGoBack()
    }

    private fun effectivePort(url: Uri): Int = if (url.port != -1) url.port else if (url.scheme == "https") 443 else 80

    private fun completeCapture(request: PermissionRequest) {
        val granted = request.resources.filter { resource ->
            capturePermissions[resource]?.let { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED } == true
        }
        if (granted.isEmpty()) request.deny() else request.grant(granted.toTypedArray())
    }

    override fun onSaveInstanceState(outState: Bundle) {
        web.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        selectedFiles?.onReceiveValue(null)
        selectedFiles = null
        capture?.deny()
        capture = null
        (web.parent as? FrameLayout)?.removeView(web)
        web.destroy()
        super.onDestroy()
    }
}
