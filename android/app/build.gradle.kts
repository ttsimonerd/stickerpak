plugins {
    id("com.android.application")
}

android {
    namespace = "com.stickerpak.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.stickerpak.app"
        minSdk = 24
        targetSdk = 34

        // CI passes these from the git tag: ./gradlew assembleRelease -PversionName=1.2.3 -PversionCode=42
        versionCode = (project.findProperty("versionCode") as String?)?.toIntOrNull() ?: 1
        versionName = (project.findProperty("versionName") as String?) ?: "1.1.0"

        // WhatsApp discovers sticker apps through this exact authority pattern.
        buildConfigField(
            "String",
            "CONTENT_PROVIDER_AUTHORITY",
            "\"com.stickerpak.app.stickercontentprovider\""
        )
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // Release signing is opt-in: set STICKERPAK_KEYSTORE (path) plus the three
    // passwords/alias in the environment and assembleRelease produces a signed
    // APK. Without them it stays unsigned, as before.
    val keystorePath = System.getenv("STICKERPAK_KEYSTORE")
    val keystoreFile = if (keystorePath != null) file(keystorePath) else null
    val canSign = keystoreFile != null && keystoreFile.exists()

    signingConfigs {
        if (canSign) {
            create("release") {
                storeFile = keystoreFile
                storePassword = System.getenv("STICKERPAK_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("STICKERPAK_KEY_ALIAS")
                keyPassword = System.getenv("STICKERPAK_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (canSign) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
}
