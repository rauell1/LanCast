plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.detekt)
}

android {
    namespace = "com.lancast.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.lancast.tv"
        minSdk = 22
        targetSdk = 35
        versionCode = providers.gradleProperty("lancastVersionCode").orNull?.toIntOrNull() ?: 20001
        versionName = providers.gradleProperty("lancastVersionName").orNull ?: "2.0.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "GITHUB_REPOSITORY", "\"rauell1/LanCast\"")
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    splits {
        abi {
            isEnable = true
            reset()
            include("armeabi-v7a", "arm64-v8a")
            isUniversalApk = true
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            val keystorePath = providers.gradleProperty("lancastKeystorePath").orNull ?: providers.environmentVariable("KEYSTORE_PATH").orNull
            val keystorePassword = providers.gradleProperty("lancastKeystorePassword").orNull ?: providers.environmentVariable("ANDROID_KEYSTORE_PASSWORD").orNull
            val keyAliasValue = providers.gradleProperty("lancastKeyAlias").orNull ?: providers.environmentVariable("ANDROID_KEY_ALIAS").orNull
            val keyPasswordValue = providers.gradleProperty("lancastKeyPassword").orNull ?: providers.environmentVariable("ANDROID_KEY_PASSWORD").orNull
            if (listOf(keystorePath, keystorePassword, keyAliasValue, keyPasswordValue).all { !it.isNullOrBlank() }) {
                signingConfig = signingConfigs.create("releaseConfigured") {
                    storeFile = file(keystorePath!!)
                    storePassword = keystorePassword
                    keyAlias = keyAliasValue
                    keyPassword = keyPasswordValue
                }
            }
        }
    }

    packaging {
        resources.excludes += setOf("META-INF/versions/9/OSGI-INF/MANIFEST.MF")
    }

    testOptions { unitTests.isIncludeAndroidResources = true }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.bundles.compose)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.bouncycastle.prov)
    debugImplementation(libs.androidx.compose.ui.tooling)
    testImplementation(libs.junit)
    // The real org.json, so unit tests can exercise the pairing handshake off-device.
    testImplementation(libs.org.json)
    androidTestImplementation(libs.androidx.test.ext.junit)
}

detekt {
    buildUponDefaultConfig = true
    config.setFrom(file("detekt.yml"))
    // Findings that existed when detekt was added; new code must not add to them.
    baseline = file("detekt-baseline.xml")
    source.setFrom("src/main/java", "src/test/java")
}
