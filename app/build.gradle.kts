import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.mcqcorrector.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.mcqcorrector.app"
        minSdk = 24
        targetSdk = 34
        versionCode = 4
        versionName = "3.1"
        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a")
        }
    }

    // A fixed key so each new build installs over the previous one.
    signingConfigs {
        create("fixed") {
            storeFile = file("signing.keystore")
            storePassword = "mcqcorrector"
            keyAlias = "mcq"
            keyPassword = "mcqcorrector"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("fixed")
        }
        debug {
            signingConfig = signingConfigs.getByName("fixed")
        }
    }

    androidResources {
        noCompress += listOf("js")
    }

    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.12.1")
    // on-device text recognition (bundled model, works offline)
    implementation("com.google.mlkit:text-recognition:16.0.1")
    // phone camera: full-resolution portrait photos, autofocus, flash
    val camerax = "1.3.4"
    implementation("androidx.camera:camera-core:$camerax")
    implementation("androidx.camera:camera-camera2:$camerax")
    implementation("androidx.camera:camera-lifecycle:$camerax")
    implementation("androidx.camera:camera-view:$camerax")
}
