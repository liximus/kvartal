package com.kvartaly.app

import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Binder
import android.os.Bundle
import android.os.IBinder
import android.os.Process
import android.os.ResultReceiver
import android.util.Log
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

// Each process owns one Python interpreter and one immutable map projection.
open class CityService : Service() {
    @Suppress("DEPRECATION")
    override fun onBind(intent: Intent): IBinder {
        val reply = requireNotNull(intent.getParcelableExtra<ResultReceiver>("reply"))
        Thread {
            val port = try {
                if (!Python.isStarted()) Python.start(AndroidPlatform(applicationContext))
                Python.getInstance().getModule("data_core.mobile_server").callAttr(
                    "start_city_server", filesDir.absolutePath, cacheDir.absolutePath,
                    intent.getStringExtra("origin"), intent.getBooleanExtra("offline", false),
                    intent.getIntExtra("workers", 1)
                ).toInt()
            } catch (exc: Throwable) {
                Log.e("CityService", "City startup failed", exc)
                0
            }
            reply.send(port, null)
        }.start()
        return Binder()
    }

    override fun onDestroy() {
        super.onDestroy()
        // Only this private city process exits. Its Python workers must not
        // survive a subsequent bind with a different origin.
        Process.killProcess(Process.myPid())
    }
}

class SecondCityService : CityService()

class CityHost(private val context: Context) {
    fun start(slot: Int, origin: String, offline: Boolean, workers: Int): CityConnection {
        val type = if (slot == 0) CityService::class.java else SecondCityService::class.java
        val link = CityConnection(context)
        val intent = Intent(context, type).putExtra("origin", origin)
            .putExtra("offline", offline).putExtra("workers", workers).putExtra("reply", link.reply)
        check(context.bindService(intent, link, Context.BIND_AUTO_CREATE))
        try {
            check(link.ready.await(35, TimeUnit.SECONDS) && link.port > 0 && link.alive())
            return link
        } catch (exc: Exception) {
            link.close()
            throw exc
        }
    }
}

class CityConnection(private val context: Context) : ServiceConnection {
    val ready = CountDownLatch(2)
    @Volatile private var binder: IBinder? = null
    @Volatile var port = 0
    val reply = object : ResultReceiver(null) {
        override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
            port = resultCode
            ready.countDown()
        }
    }

    override fun onServiceConnected(name: ComponentName, service: IBinder) {
        binder = service
        ready.countDown()
    }

    override fun onServiceDisconnected(name: ComponentName) {
        binder = null
        port = 0
        ready.countDown()
    }

    fun alive() = binder?.isBinderAlive == true && port > 0

    fun close() {
        val old = binder
        context.unbindService(this)
        binder = null
        // Allow Android to destroy the old process before reusing its slot.
        for (i in 1..100) {
            if (old?.isBinderAlive != true) break
            Thread.sleep(10)
        }
    }
}
