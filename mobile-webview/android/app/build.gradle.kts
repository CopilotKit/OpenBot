plugins {
    id("com.android.application")
}

android {
    namespace = "ai.openbot.webview"
    compileSdk = 36

    defaultConfig {
        applicationId = "ai.openbot.ataicodex.webview"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1"
        val website = providers.gradleProperty("openBotWebUrl").orElse("https://my.open.bot")
        resValue("string", "openbot_web_url", website.get())
    }

    buildFeatures {
        resValues = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.activity:activity:1.10.1")
}
