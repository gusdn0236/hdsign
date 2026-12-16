@echo off
title HD사인 지시서 업데이트 중...
REM HD Sign Worksheet launcher.
REM Master location: Z:\worksheet-program\launch_hdsign_worksheet.bat
REM (Each PC must have Z: mapped to \\Main\hyundai-share-root.)
REM Each PC desktop shortcut should target THIS .bat file.
REM First launch: full copy from master (slow, ~30s).
REM Subsequent launches: only changed files (instant).

REM Switch CWD to a local folder so cmd does not complain about UNC.
pushd "%TEMP%" >nul

set "SRC=Z:\worksheet-program\hdsign_worksheet"
set "DST=C:\HDSign\hdsign_worksheet"
set "EXE=%DST%\hdsign_worksheet.exe"

REM --- 2026-12-16: 현장 에이전트(파일 여는 부분만, 화면 없음)도 뒤에서 같이 켬 ---
REM 홈페이지 발주관리 [FS에서 열기]·[폴더 열기]는 이 PC 의 현장 에이전트(127.0.0.1:17345)에
REM 부탁하는 구조라, 사무실 PC 엔 에이전트가 없어 "Failed to fetch" 가 나던 것.
REM 현장 실행기(launcher.vbs)와 똑같이 네트워크 마스터 -> 로컬 복사본(+config.json)으로 실행.
REM 워처가 이미 떠 있어도 이 블록은 돈다(아래 이미-실행 검사보다 먼저).
set "FA_NET=Z:\field-agent\dist"
set "FA_BIN=%LOCALAPPDATA%\HDSignFieldViewer\bin"
tasklist /FI "IMAGENAME eq hdsign_field_agent.exe" 2>nul | "%SystemRoot%\System32\find.exe" /I "hdsign_field_agent.exe" >nul
if not %ERRORLEVEL%==0 (
    if not exist "%FA_BIN%" mkdir "%FA_BIN%" 2>nul
    if exist "%FA_NET%\hdsign_field_agent.exe" copy /Y "%FA_NET%\hdsign_field_agent.exe" "%FA_BIN%\" >nul 2>nul
    if exist "%FA_NET%\config.json" copy /Y "%FA_NET%\config.json" "%FA_BIN%\" >nul 2>nul
    if exist "%FA_BIN%\hdsign_field_agent.exe" start "" /belownormal /b "%FA_BIN%\hdsign_field_agent.exe"
)

REM If already running, do nothing (avoid double-launch + robocopy lock).
tasklist /FI "IMAGENAME eq hdsign_worksheet.exe" 2>nul | find /I "hdsign_worksheet.exe" >nul
if %ERRORLEVEL%==0 exit /b 0

if not exist "%DST%" mkdir "%DST%"

if exist "%SRC%" (
    echo HD사인 지시서 프로그램 업데이트 중...
    echo 잠시만 기다려주세요.
    robocopy "%SRC%" "%DST%" /MIR /R:1 /W:1 /MT:8 /NFL /NDL /NJH /NJS /NC /NS /NP >nul
    if errorlevel 8 (
        echo [경고] 네트워크 업데이트 실패 - 이전 버전으로 실행합니다.
    )
) else (
    echo [경고] 마스터 폴더에 접근할 수 없습니다 - 이전 버전으로 실행합니다.
    echo        %SRC%
    echo        이 PC 에 Z: 드라이브가 매핑돼 있는지 확인해주세요.
)

if not exist "%EXE%" (
    echo.
    echo [오류] hdsign_worksheet.exe 를 찾을 수 없습니다:
    echo   %EXE%
    echo 마스터 폴더에 접근 가능한지 확인해주세요:
    echo   %SRC%
    pause
    exit /b 1
)

REM --- Self-heal the desktop shortcut so it ALWAYS shows the HD Sign logo ---
REM The .ico ships inside the program folder (PyInstaller bundles data files under
REM _internal\), so after the sync above this path is guaranteed to exist locally.
REM We (re)point every desktop shortcut that targets this .bat at that .ico, and
REM create one if none exists yet.
set "ICO=%DST%\_internal\hdsign_worksheet.ico"
set "THISBAT=%~f0"
REM 2026-12-16: 바로가기를 Z: 에서 꺼내 쓰면 처음엔 아이콘 파일이 아직 없어 Windows 가
REM 빈 아이콘을 캐시에 박아둠 -> 경로가 같아서 고칠 게 없다고 넘어가 계속 빈 아이콘이었음.
REM 이제 바탕화면+작업표시줄 고정의 우리 바로가기(대상 이름 launch_hdsign_worksheet.bat)를
REM 로컬 .ico 로 맞추고, 바꿨거나 이 PC 첫 실행(표시 파일 없음)이면 아이콘 캐시 새로고침.
set "ICOFLAG=C:\HDSign\icon_fixed_v2.flag"
if exist "%ICO%" (
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$ico='%ICO%'; $flag='%ICOFLAG%'; $sh=New-Object -ComObject WScript.Shell; $want=$ico+',0'; $chg=$false; $found=$false;" ^
      "$desk=[Environment]::GetFolderPath('Desktop'); $pin=Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar';" ^
      "foreach ($d in @($desk,$pin)) { Get-ChildItem -LiteralPath $d -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {" ^
      "  $l=$sh.CreateShortcut($_.FullName);" ^
      "  if ($l.TargetPath -like '*\launch_hdsign_worksheet.bat') { if ($d -eq $desk) { $found=$true }; if (($l.IconLocation -ne $want) -or -not (Test-Path $flag)) { $l.IconLocation=$want; $l.Save(); $chg=$true } }" ^
      "} };" ^
      "if (-not $found) { $l=$sh.CreateShortcut((Join-Path $desk 'HD Sign Worksheet.lnk')); $l.TargetPath='%THISBAT%'; $l.WorkingDirectory=(Split-Path '%THISBAT%'); $l.IconLocation=$want; $l.Save(); $chg=$true };" ^
      "if ($chg) { Start-Process -WindowStyle Hidden ie4uinit.exe -ArgumentList '-show' -ErrorAction SilentlyContinue };" ^
      "if (-not (Test-Path $flag)) { New-Item -ItemType File -Path $flag -Force | Out-Null }" 2>nul
)

start "" "%EXE%"
exit /b 0
