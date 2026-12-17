@echo off
rem LanCast Gradle launcher for Windows. See gradlew for details.
setlocal
set "APP_DIR=%~dp0"
if exist "%APP_DIR%gradle\wrapper\gradle-wrapper.jar" (
  java -classpath "%APP_DIR%gradle\wrapper\gradle-wrapper.jar" org.gradle.wrapper.GradleWrapperMain %*
  exit /b %ERRORLEVEL%
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%gradle\wrapper\bootstrap.ps1" %*
exit /b %ERRORLEVEL%
