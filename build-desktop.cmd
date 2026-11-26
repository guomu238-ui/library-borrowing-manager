@echo off
setlocal
call "D:\Program Files\Microsoft Visual Studio\Community\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 exit /b 1
cmake -S "%~dp0." -B "%~dp0build\desktop-build" -G Ninja -DCMAKE_MAKE_PROGRAM="E:\Dev\mingw64\bin\ninja.exe" -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=cl -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded -DLIBRARY_BUILD_DESKTOP=ON
if errorlevel 1 exit /b 1
cmake --build "%~dp0build\desktop-build" --target library_desktop
if errorlevel 1 exit /b 1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\package_desktop.ps1"
exit /b %errorlevel%
