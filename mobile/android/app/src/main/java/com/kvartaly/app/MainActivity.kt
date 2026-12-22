package com.kvartaly.app

import android.annotation.SuppressLint
import android.graphics.Color
import android.os.Bundle
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.util.Locale

class MainActivity : AppCompatActivity() {
    private var webView: WebView? = null
    private var loadingOverlay: View? = null
    private var statusText: TextView? = null
    private var lastBackAt = 0L
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false

    inner class TtsBridge {
        @JavascriptInterface
        fun speak(text: String) {
            if (!ttsReady || text.isBlank()) return
            runOnUiThread {
                tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "kvartaly_announce")
            }
        }

        @JavascriptInterface
        fun stop() {
            runOnUiThread {
                tts?.stop()
            }
        }

        @JavascriptInterface
        fun isAvailable(): Boolean = ttsReady
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        enableFullscreen()

        tts = TextToSpeech(this) { status ->
            if (status == TextToSpeech.SUCCESS) {
                val res = tts?.setLanguage(Locale("ru", "RU"))
                if (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED) {
                    tts?.setSpeechRate(0.95f)
                    ttsReady = true
                }
            }
        }

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#101a19"))
        }

        val wv = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#101a19"))
            visibility = View.INVISIBLE
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                cacheMode = WebSettings.LOAD_DEFAULT
                useWideViewPort = true
                loadWithOverviewMode = true
            }
            webChromeClient = WebChromeClient()
            addJavascriptInterface(TtsBridge(), "AndroidTTS")
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    loadingOverlay?.visibility = View.GONE
                    visibility = View.VISIBLE
                }
            }
        }
        webView = wv

        val status = TextView(this).apply {
            text = "Запуск карты…"
            setTextColor(Color.parseColor("#f6f6ed"))
            textSize = 15f
            gravity = Gravity.CENTER
            setPadding(0, 24, 0, 0)
        }
        statusText = status

        val overlay = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#101a19"))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            addView(ProgressBar(this@MainActivity))
            addView(status)
        }
        loadingOverlay = overlay

        root.addView(wv)
        root.addView(overlay)
        setContentView(root)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val now = SystemClock.elapsedRealtime()
                if (now - lastBackAt < 1800L) {
                    finish()
                    return
                }
                lastBackAt = now
                webView?.evaluateJavascript(
                    "document.dispatchEvent(new KeyboardEvent('keydown',{code:'Escape',key:'Escape',bubbles:true}));",
                    null
                )
                Toast.makeText(this@MainActivity, "Нажмите «Назад» ещё раз для выхода", Toast.LENGTH_SHORT).show()
            }
        })

        Thread({
            try {
                if (!Python.isStarted()) {
                    Python.start(AndroidPlatform(this))
                }
                val py = Python.getInstance()
                val mod = py.getModule("data_core.mobile_server")
                val staticRoot = File(filesDir, "chaquopy/AssetFinder/app").absolutePath
                val port = mod.callAttr(
                    "start_mobile_server",
                    filesDir.absolutePath,
                    cacheDir.absolutePath,
                    staticRoot,
                    8767,
                    2,
                    CityHost(applicationContext)
                ).toInt()
                val url = "http://127.0.0.1:$port/debug_renderer/hq_slice.html?mobile=1"
                runOnUiThread {
                    webView?.loadUrl(url)
                }
            } catch (exc: Throwable) {
                runOnUiThread {
                    statusText?.text = "Не удалось запустить сервер карты:\n${exc.message ?: exc.javaClass.simpleName}"
                }
            }
        }, "kvartaly-py-boot").start()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) enableFullscreen()
    }

    private fun enableFullscreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.hide(WindowInsetsCompat.Type.systemBars())
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    }

    override fun onDestroy() {
        tts?.stop()
        tts?.shutdown()
        tts = null
        ttsReady = false
        webView?.destroy()
        webView = null
        Thread({
            try {
                if (Python.isStarted()) {
                    Python.getInstance()
                        .getModule("data_core.mobile_server")
                        .callAttr("stop_mobile_server")
                }
            } catch (_: Throwable) {
            }
        }, "kvartaly-py-stop").start()
        super.onDestroy()
    }
}
