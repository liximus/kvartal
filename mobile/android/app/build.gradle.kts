import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.chaquo.python")
}

val repoRoot = rootProject.projectDir.resolve("../..").canonicalFile
val generatedPythonDir = layout.buildDirectory.dir("generated/kvartaly/python")

val syncAppSources by tasks.registering(Copy::class) {
    into(generatedPythonDir)

    from(repoRoot.resolve("data_core")) {
        into("data_core")
        exclude("**/__pycache__/**", "*.pyc")
    }
    from(repoRoot.resolve("vision")) {
        into("vision")
        include("__init__.py", "trees_sat.py")
    }
    from(repoRoot.resolve("debug_renderer")) {
        into("debug_renderer")
    }
    doLast {
        val pkgInit = generatedPythonDir.get().file("debug_renderer/__init__.py").asFile
        pkgInit.parentFile.mkdirs()
        if (!pkgInit.exists()) {
            pkgInit.writeText("")
        }
    }
}

tasks.named("preBuild") {
    dependsOn(syncAppSources)
}
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("PythonSources") }.configureEach {
    dependsOn(syncAppSources)
}
tasks.matching { it.name.startsWith("generate") && it.name.endsWith("PythonRequirementsAssets") }.configureEach {
    doFirst {
        val customGeos = file("prebuilt/arm64-v8a/libgeos_c.so")
        if (customGeos.exists()) {
            val pipDir = layout.buildDirectory.dir("python/pip").get().asFile
            pipDir.walkTopDown()
                .filter { it.isFile && it.name == "libgeos_c.so" }
                .forEach { target ->
                    customGeos.copyTo(target, overwrite = true)
                    logger.lifecycle("Overrode Chaquopy libgeos_c.so with GEOS 3.12.2: ${target}")
                }
        }
    }
}

android {
    namespace = "com.kvartaly.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.kvartaly.app"
        minSdk = 26
        targetSdk = 34
        versionCode = 5
        versionName = "0.1.4"

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    signingConfigs {
        val defaultKs = file("${System.getProperty("user.home")}/.config/kvartal/release.keystore")
        val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            ?: if (defaultKs.isFile) defaultKs.absolutePath else null
        val defaultPassFile = file("${System.getProperty("user.home")}/.config/kvartal/keystore.pass")
        val ksPass = System.getenv("ANDROID_KEYSTORE_PASS")
            ?: if (defaultPassFile.isFile) defaultPassFile.readText().trim() else null
        val ksAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "kvartal"
        val ksKeyPass = System.getenv("ANDROID_KEY_PASS") ?: ksPass

        if (!ksPath.isNullOrBlank() && !ksPass.isNullOrBlank() && file(ksPath).isFile) {
            create("release") {
                storeFile = file(ksPath)
                storePassword = ksPass
                keyAlias = ksAlias
                keyPassword = ksKeyPass
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

}

chaquopy {
    defaultConfig {
        version = "3.10"
        val localProps = Properties().apply {
            val f = rootProject.file("local.properties")
            if (f.isFile) f.inputStream().use { load(it) }
        }
        val customPython = System.getenv("BUILD_PYTHON") ?: localProps.getProperty("python.dir")
        if (!customPython.isNullOrBlank()) {
            buildPython(customPython)
        }
        extractPackages("debug_renderer")
        pip {
            install("requests")
            install("numpy")
            install("pillow")
            install("shapely==1.8.5")
            install("pyproj")
            install("opencv-python-headless==4.5.1.48")
            install("beautifulsoup4")
            install("lxml")
            install("socksio")
        }
    }
    sourceSets {
        getByName("main") {
            srcDir(generatedPythonDir)
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
}
