package com.mcqcorrector.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.util.Base64
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var cam: ScanCamera
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermission: PermissionRequest? = null

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val uris = mutableListOf<Uri>()
        val data = result.data
        if (result.resultCode == RESULT_OK && data != null) {
            val clip = data.clipData
            if (clip != null) {
                for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
            } else {
                data.data?.let { uris.add(it) }
            }
        }
        fileCallback?.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        fileCallback = null
    }

    private val askNativeCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) showCamera() else callJs("window.__camClosed && window.__camClosed('Camera permission was not given')")
    }

    private fun showCamera() {
        cam.view.visibility = View.VISIBLE
        cam.start()
    }

    private fun hideCamera() {
        cam.stop()
        cam.view.visibility = View.GONE
    }

    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val req = pendingPermission
        pendingPermission = null
        if (req != null) {
            if (granted) req.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else req.deny()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web = WebView(this)
        cam = ScanCamera(this,
            onPhoto = { b64 -> web.evaluateJavascript("window.__photo && window.__photo('$b64')", null) },
            onClosed = { cam.view.visibility = View.GONE; callJs("window.__camClosed && window.__camClosed()") })
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(cam.view, LinearLayout.LayoutParams(-1, 0, 1.35f))
        root.addView(web, LinearLayout.LayoutParams(-1, 0, 1f))
        cam.view.visibility = View.GONE
        setContentView(root)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.settings.allowFileAccess = false
        web.addJavascriptInterface(Bridge(), "AndroidBridge")

        web.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.host == "appassets.androidplatform.net") return false
                try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) {}
                return true
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (!request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
                        request.deny(); return@runOnUiThread
                    }
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                    } else {
                        pendingPermission = request
                        askCamera.launch(Manifest.permission.CAMERA)
                    }
                }
            }

            override fun onShowFileChooser(
                webView: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                val accepts = params.acceptTypes.joinToString(",")
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    if (accepts.contains(".docx")) {
                        type = "*/*"
                    } else {
                        type = "image/*"
                    }
                    if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                return try {
                    pickFiles.launch(Intent.createChooser(intent, "Choose"))
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    false
                }
            }
        }

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    @Suppress("DEPRECATION")
    @Deprecated("Back button closes the camera first")
    override fun onBackPressed() {
        if (cam.view.visibility == View.VISIBLE) {
            hideCamera(); callJs("window.__camClosed && window.__camClosed()")
        } else {
            super.onBackPressed()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    private fun callJs(script: String) = runOnUiThread { web.evaluateJavascript(script, null) }

    inner class Bridge {
        private val recognizer by lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }

        /** Reads printed and handwritten Latin letters and digits on the phone (no internet).
         *  The answer comes back through window.__ocrDone(id, json). */
        @JavascriptInterface
        fun ocr(id: String, imageBase64: String) {
            val qid = JSONObject.quote(id)
            try {
                val bytes = Base64.decode(imageBase64, Base64.DEFAULT)
                val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                if (bmp == null) { callJs("window.__ocrDone($qid,'null')"); return }
                recognizer.process(InputImage.fromBitmap(bmp, 0))
                    .addOnSuccessListener { t ->
                        val arr = JSONArray()
                        for (block in t.textBlocks) for (line in block.lines) {
                            val els = JSONArray()
                            for (e in line.elements) {
                                val o = JSONObject().put("text", e.text)
                                e.boundingBox?.let { b -> o.put("box", JSONArray().put(b.left).put(b.top).put(b.right).put(b.bottom)) }
                                els.put(o)
                            }
                            val lo = JSONObject().put("text", line.text).put("elements", els)
                            line.boundingBox?.let { b -> lo.put("box", JSONArray().put(b.left).put(b.top).put(b.right).put(b.bottom)) }
                            arr.put(lo)
                        }
                        callJs("window.__ocrDone($qid,${JSONObject.quote(arr.toString())})")
                    }
                    .addOnFailureListener { callJs("window.__ocrDone($qid,'null')") }
            } catch (e: Exception) {
                callJs("window.__ocrDone($qid,'null')")
            }
        }

        @JavascriptInterface
        fun startCamera() {
            runOnUiThread {
                if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) showCamera()
                else askNativeCamera.launch(Manifest.permission.CAMERA)
            }
        }

        @JavascriptInterface
        fun stopCamera() { runOnUiThread { hideCamera() } }

        /** kind: 1 good, 0 problem, -1 neutral */
        @JavascriptInterface
        fun cameraStatus(text: String, kind: Int) {
            cam.setStatus(text, when (kind) { 1 -> true; 0 -> false; else -> null })
        }

        /** Copies a file shipped with the app (the printable answer sheet) to Downloads and offers to open it. */
        @JavascriptInterface
        fun saveAsset(name: String, mime: String): String {
            return try {
                val bytes = assets.open(name).use { it.readBytes() }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        put(MediaStore.Downloads.MIME_TYPE, mime)
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return "error:could not create the file"
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                    runOnUiThread {
                        try {
                            startActivity(Intent.createChooser(Intent(Intent.ACTION_VIEW).apply {
                                setDataAndType(uri, mime); addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }, "Open"))
                        } catch (_: Exception) {}
                    }
                    "Saved to Downloads/$name"
                } else {
                    val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
                    val f = File(dir, name); f.writeBytes(bytes)
                    "Saved to ${f.absolutePath}"
                }
            } catch (e: Exception) { "error:" + (e.message ?: "could not save") }
        }

        @JavascriptInterface
        fun saveFile(name: String, data: String): String {
            return try {
                val bytes = data.toByteArray(Charsets.UTF_8)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        put(MediaStore.Downloads.MIME_TYPE, "text/csv")
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return "error:could not create the file"
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                    runOnUiThread { shareUri(uri) }
                    "Saved to Downloads/$name"
                } else {
                    val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
                    val f = File(dir, name)
                    f.writeBytes(bytes)
                    "Saved to ${f.absolutePath}"
                }
            } catch (e: Exception) {
                "error:" + (e.message ?: "could not save")
            }
        }

        @JavascriptInterface
        fun copy(text: String) {
            runOnUiThread {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("CSV", text))
                Toast.makeText(this@MainActivity, "Copied", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun shareUri(uri: Uri) {
        try {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/csv"
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(send, "Share results"))
        } catch (_: Exception) {}
    }
}
