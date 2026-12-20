package com.mcqcorrector.app

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Base64
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Full-resolution portrait camera shown above the app. It captures a page by itself when the
 * sheet is held steady, and hands each photo (JPEG, base64) to the page through onPhoto.
 */
class ScanCamera(
    private val activity: AppCompatActivity,
    private val onPhoto: (String) -> Unit,
    private val onClosed: () -> Unit
) {
    val view: FrameLayout = FrameLayout(activity)
    private val preview = PreviewView(activity)
    private val status = TextView(activity)
    private val frame = View(activity)
    private val flash = View(activity)
    private val autoBtn = Button(activity)
    private val lightBtn = Button(activity)

    private var provider: ProcessCameraProvider? = null
    private var camera: Camera? = null
    private var capture: ImageCapture? = null
    private val analysisExec = Executors.newSingleThreadExecutor()
    private val workExec = Executors.newSingleThreadExecutor()

    @Volatile private var auto = true
    @Volatile private var busy = false
    @Volatile private var torch = false
    private var prev: IntArray? = null
    private var lastShot: IntArray? = null
    private var stillSince = 0L
    private var movedSinceShot = true
    private var lastShotTime = 0L

    init {
        view.setBackgroundColor(Color.BLACK)
        preview.scaleType = PreviewView.ScaleType.FIT_CENTER
        view.addView(preview, FrameLayout.LayoutParams(-1, -1))

        // guide frame (A4 shape)
        frame.background = GradientDrawable().apply { setStroke(5, Color.argb(200, 255, 255, 255)); cornerRadius = 18f }
        view.addView(frame, FrameLayout.LayoutParams(-1, -1).apply { setMargins(40, 40, 40, 170) })

        flash.setBackgroundColor(Color.WHITE); flash.alpha = 0f
        view.addView(flash, FrameLayout.LayoutParams(-1, -1))

        status.setTextColor(Color.WHITE); status.textSize = 16f; status.setPadding(28, 18, 28, 18)
        status.background = GradientDrawable().apply { setColor(Color.argb(170, 0, 0, 0)); cornerRadius = 24f }
        status.text = "Hold the sheet inside the frame"
        view.addView(status, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { setMargins(24, 24, 24, 0) })

        val bar = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER; setPadding(8, 8, 8, 16) }
        fun btn(b: Button, text: String, primary: Boolean = false, click: () -> Unit) {
            b.text = text; b.isAllCaps = false; b.textSize = 15f
            b.setTextColor(if (primary) Color.WHITE else Color.BLACK)
            b.background = GradientDrawable().apply { setColor(if (primary) Color.rgb(224, 17, 95) else Color.WHITE); cornerRadius = 40f }
            b.setOnClickListener { click() }
            bar.addView(b, LinearLayout.LayoutParams(0, 130, if (primary) 1.4f else 1f).apply { setMargins(10, 0, 10, 0) })
        }
        btn(autoBtn, "Auto: on") { auto = !auto; autoBtn.text = if (auto) "Auto: on" else "Auto: off" }
        btn(Button(activity), "Capture", true) { shoot() }
        btn(lightBtn, "Light") { torch = !torch; camera?.cameraControl?.enableTorch(torch) }
        btn(Button(activity), "Close") { stop(); onClosed() }
        view.addView(bar, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))

        @SuppressLint("ClickableViewAccessibility")
        preview.setOnTouchListener { _, e ->
            if (e.action == MotionEvent.ACTION_UP) {
                val p = preview.meteringPointFactory.createPoint(e.x, e.y)
                camera?.cameraControl?.startFocusAndMetering(FocusMeteringAction.Builder(p).build())
            }
            true
        }
    }

    fun setStatus(text: String, good: Boolean?) {
        activity.runOnUiThread {
            status.text = text
            val c = when (good) { true -> Color.argb(210, 11, 122, 75); false -> Color.argb(210, 196, 18, 47); null -> Color.argb(170, 0, 0, 0) }
            (status.background as GradientDrawable).setColor(c)
        }
    }

    fun start() {
        val f = ProcessCameraProvider.getInstance(activity)
        f.addListener({
            try {
                val p = f.get(); provider = p
                val pv = Preview.Builder().build().also { it.setSurfaceProvider(preview.surfaceProvider) }
                val rot = activity.windowManager.defaultDisplay.rotation
                val cap = ImageCapture.Builder()
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
                    .setTargetRotation(rot)
                    .build()
                capture = cap
                val an = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                an.setAnalyzer(analysisExec) { img -> watch(img) }
                p.unbindAll()
                camera = p.bindToLifecycle(activity, CameraSelector.DEFAULT_BACK_CAMERA, pv, cap, an)
            } catch (e: Exception) {
                setStatus("Camera could not start: ${e.message}", false)
            }
        }, ContextCompat.getMainExecutor(activity))
    }

    fun stop() {
        try { camera?.cameraControl?.enableTorch(false) } catch (_: Exception) {}
        torch = false
        provider?.unbindAll()
        camera = null
    }

    /** Small grey thumbnail of the frame, used to tell when the sheet is held still. */
    private fun watch(img: ImageProxy) {
        try {
            val plane = img.planes[0]; val buf = plane.buffer; val rs = plane.rowStride
            val w = img.width; val h = img.height; val gw = 48; val gh = 64
            val g = IntArray(gw * gh); var sum = 0L
            for (j in 0 until gh) for (i in 0 until gw) {
                // sample in portrait orientation regardless of sensor orientation
                val x = if (img.imageInfo.rotationDegrees % 180 == 0) i * w / gw else j * w / gh
                val y = if (img.imageInfo.rotationDegrees % 180 == 0) j * h / gh else i * h / gw
                val v = buf.get(y * rs + x).toInt() and 0xff
                g[j * gw + i] = v; sum += v
            }
            val mean = sum.toDouble() / g.size
            var varSum = 0.0; for (v in g) varSum += (v - mean) * (v - mean)
            val sd = sqrt(varSum / g.size)
            val p = prev
            val motion = if (p == null) 99.0 else g.indices.sumOf { abs(g[it] - p[it]) }.toDouble() / g.size
            prev = g
            val now = System.currentTimeMillis()
            if (motion > 5.0) { stillSince = now; movedSinceShot = true }
            val ls = lastShot
            val fresh = ls == null || g.indices.sumOf { abs(g[it] - ls[it]) }.toDouble() / g.size > 9.0
            val paper = mean > 70 && sd > 18
            if (auto && !busy && paper && fresh && movedSinceShot && now - stillSince > 650 && now - lastShotTime > 1200) {
                activity.runOnUiThread { shoot() }
            }
        } catch (_: Exception) {
        } finally { img.close() }
    }

    fun shoot() {
        val cap = capture ?: return
        if (busy) return
        busy = true; lastShotTime = System.currentTimeMillis(); movedSinceShot = false; lastShot = prev
        flash.alpha = 0.8f; flash.animate().alpha(0f).setDuration(250).start()
        vibrate()
        setStatus("Reading…", null)
        cap.takePicture(ContextCompat.getMainExecutor(activity), object : ImageCapture.OnImageCapturedCallback() {
            override fun onCaptureSuccess(image: ImageProxy) {
                val rot = image.imageInfo.rotationDegrees
                val buf = image.planes[0].buffer
                val bytes = ByteArray(buf.remaining()); buf.get(bytes)
                image.close()
                workExec.execute {
                    try {
                        val b64 = toUprightJpeg(bytes, rot)
                        activity.runOnUiThread { onPhoto(b64) }
                    } catch (e: Exception) {
                        setStatus("Could not use that photo, try again", false)
                    } finally { busy = false }
                }
            }
            override fun onError(exc: ImageCaptureException) { busy = false; setStatus("Capture failed, try again", false) }
        })
    }

    private fun toUprightJpeg(bytes: ByteArray, rot: Int): String {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
        var sample = 1
        while (max(o.outWidth, o.outHeight) / (sample * 2) >= 2400) sample *= 2
        var bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
        val longSide = max(bmp.width, bmp.height)
        val scale = if (longSide > 2600) 2600f / longSide else 1f
        if (rot != 0 || scale != 1f) {
            val m = Matrix(); m.postScale(scale, scale); m.postRotate(rot.toFloat())
            val r = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
            if (r != bmp) bmp.recycle(); bmp = r
        }
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, 88, out); bmp.recycle()
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    private fun vibrate() {
        try {
            val v = activity.getSystemService(Vibrator::class.java) ?: return
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(40, VibrationEffect.DEFAULT_AMPLITUDE))
            else @Suppress("DEPRECATION") v.vibrate(40)
        } catch (_: Exception) {}
    }
}
