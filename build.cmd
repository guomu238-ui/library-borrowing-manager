@echo off
setlocal
rem Chinese MSVC writes /showIncludes in ANSI bytes that Ninja cannot match against
rem the UTF-8 prefix CMake stores, so header dependencies are lost. Always clean-build.
call "D:\Program Files\Microsoft Visual Studio\Community\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 (
    echo vcvars64.bat failed
    exit /b 1
)
set "PATH=E:\Dev\mingw64\bin;%PATH%"

echo === compiler ===
cl 2>&1 | findstr /C:"x64"
echo === configure ===
cmake -S "%~dp0." -B "%~dp0build" -G Ninja -DCMAKE_MAKE_PROGRAM="E:\Dev\mingw64\bin\ninja.exe" -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=cl
if errorlevel 1 exit /b 1

echo === build ===
rem A previous ANSI /showIncludes cache can contain invalid UTF-8 paths.
rem This script already clean-builds every time; discard only Ninja's header cache.
if exist "%~dp0build\.ninja_deps" (
    del /q "%~dp0build\.ninja_deps"
    if errorlevel 1 exit /b 1
)
cmake --build "%~dp0build" --clean-first
exit /b %errorlevel%
