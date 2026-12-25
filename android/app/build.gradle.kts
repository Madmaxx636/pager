import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "app.pager.android"
    compileSdk = 34
    // The known, harmless findings are recorded in lint-baseline.xml; anything new fails the check (see .github/workflows/ci.yml).
    lint { baseline = file("lint-baseline.xml") }

    defaultConfig {
        applicationId = "app.pager.android"
        minSdk = 26
        targetSdk = 34
        // One version for every app: the VERSION file at the top of the repo (the release script changes only that).
        val v = rootProject.file("../VERSION").readText().trim()
        val (major, minor, patch) = v.split(".").map { it.toInt() }
        versionCode = major * 10000 + minor * 100 + patch
        versionName = v
        // The encryption library is native code, about 12 MB for each kind of processor, so each file carries one. The normal file is for 64-bit phones;
        // the release script also builds -Pabis=armeabi-v7a for 32-bit ones, which the app picks by itself when updating.
        ndk { abiFilters += ((project.findProperty("abis") as String?) ?: "arm64-v8a").split(",") }
    }

    buildFeatures { compose = true }
    // Lookup tables for BouncyCastle's post-quantum signatures: over a megabyte, and Pager only uses its Ed25519 check.
    packaging { resources { excludes += "org/bouncycastle/pqc/**" } }

    // The release key lives outside the repository: ~/.config/pager/android-signing.properties (or the file named by PAGER_ANDROID_SIGNING).
    // Lose that key and no phone can ever be updated, so back it up. Without it, release builds are unsigned unless -PdebugSign is given.
    val signingProps = Properties().apply {
        val f = file(System.getenv("PAGER_ANDROID_SIGNING") ?: "${System.getProperty("user.home")}/.config/pager/android-signing.properties")
        if (f.exists()) f.inputStream().use { load(it) }
    }
    signingConfigs {
        if (signingProps.isNotEmpty()) create("release") {
            storeFile = file(signingProps.getProperty("storeFile"))
            storePassword = signingProps.getProperty("storePassword")
            keyAlias = signingProps.getProperty("keyAlias")
            keyPassword = signingProps.getProperty("keyPassword")
        }
    }

    buildTypes {
        debug { manifestPlaceholders["cleartext"] = "true" }
        release {
            // Plain HTTP only for local trial builds (-PdebugSign); real releases require HTTPS.
            manifestPlaceholders["cleartext"] = if (project.hasProperty("debugSign")) "true" else "false"
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Local trial builds only (plain HTTP allowed): ./gradlew assembleRelease -PdebugSign. Everything else is signed with the release key.
            signingConfig = if (project.hasProperty("debugSign")) signingConfigs.getByName("debug") else signingConfigs.findByName("release")
        }
    }
    testOptions { unitTests.isReturnDefaultValues = true }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.09.03")
    implementation(composeBom)
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.zxing:core:3.5.3")
    implementation("androidx.profileinstaller:profileinstaller:1.4.1")
    implementation("androidx.fragment:fragment-ktx:1.8.4")
    // Android Auto: the chat list in the car (templated messaging needs car API level 7)
    implementation("androidx.car.app:app:1.7.0")
    implementation("androidx.car.app:app-projected:1.7.0")
    implementation("androidx.biometric:biometric:1.1.0")
    // End-to-end encryption (Olm/Megolm), the same Rust library the web app uses.
    implementation("org.matrix.rustcomponents:crypto-android:26.05.12")
    implementation("net.java.dev.jna:jna:5.14.0@aar")
    // Checks that the update information (latest.json) was signed with the project's release key (Ed25519). Only its RFC 8032 signature code is used.
    // Stay on 1.82 for now: from 1.83 the jar carries Java 25 class files, which the Compose build tool (produceReleaseComposeMapping) cannot read yet ("Unsupported class file major version 69").
    implementation("org.bouncycastle:bcprov-jdk18on:1.82")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
}
