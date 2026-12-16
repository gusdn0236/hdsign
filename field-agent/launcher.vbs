' HD Sign Field Worksheet - Integrated Launcher
' 1. Start hdsign_field_agent.exe if not already running (background)
' 2. Open the sidebar (/field) in --app mode using a Chromium browser
'    (Chrome / Edge / Brave / Vivaldi — whichever is installed)
' 3. Wait for that window to close, then stop the agent
'    (closing the sidebar = closing the whole thing).
'
' If no Chromium browser is found, falls back to the default browser
' (no dedicated window / no auto-stop in that case — install Chrome or Edge for the full flow).
'
' Place this on the network share. Each field PC just needs a shortcut
' (.lnk) on its desktop pointing to this .vbs.

Option Explicit

Dim shell, fso, scriptDir, agentExeNet, agentExe, binDir, sidebarUrl, profileDir
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
' 네트워크 마스터 .exe — 배포 스크립트가 여기에 새 빌드를 떨군다.
agentExeNet = scriptDir & "\hdsign_field_agent.exe"
sidebarUrl = "https://hdsigncraft.com/field"
' 전용 프로필 — 브라우저 메인 프로필의 "마지막 창 상태" 를 안 건드리려고 분리.
profileDir = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\HDSignFieldViewer"
' 실제로 실행하는 .exe 는 항상 이 로컬 복사본 — 네트워크 마스터를 직접 실행하면 그 파일이
' 잠겨서, 다음 배포 때 "프로그램 먼저 꺼 달라" 고 일일이 부탁해야 했다(워처와 동일한 구조로
' 통일: 네트워크는 마스터만, 실행은 로컬 복사본). 이 .vbs 가 띄울 때마다 네트워크 → 로컬로
' (에이전트가 안 떠 있을 때만) 덮어써서 다음 실행에 새 버전이 자동 반영된다.
binDir = profileDir & "\bin"
agentExe = binDir & "\hdsign_field_agent.exe"

' --- 0a. Self-heal the desktop shortcut icon ----------------------------
' The shipped .lnk files point IconLocation at the UNC .ico
' (\\Main\현대공유\field-agent\hdsign_field.ico). Explorer is flaky about
' fetching icons over UNC — especially with a non-ASCII share name — so the
' shortcuts often render as a blank page. Fix: copy the .ico to a local path
' once, then re-point any desktop shortcut that launches this program at the
' local copy. Best-effort — never let this block startup.
On Error Resume Next
Dim icoSrc, icoLocal, wantIcon, deskDir, deskFolder, f, lnk, isOurs, icoFlag, firstFix, iconChanged, lnkDirs, ld
' 2026-12-16: 바꿔도 Windows 아이콘 캐시가 빈 아이콘을 계속 보여줘서 -> 바꿨거나 이 PC 첫 실행이면
' 캐시 새로고침(ie4uinit -show). 작업표시줄 고정 바로가기도 같이 고침.
icoSrc = scriptDir & "\..\hdsign_field.ico"
If Not fso.FileExists(icoSrc) Then icoSrc = scriptDir & "\hdsign_field.ico"
icoLocal = profileDir & "\hdsign_field.ico"
icoFlag = profileDir & "\icon_fixed_v2.flag"
If Not fso.FolderExists(profileDir) Then fso.CreateFolder(profileDir)
If fso.FileExists(icoSrc) And Not fso.FileExists(icoLocal) Then
    fso.CopyFile icoSrc, icoLocal, True
ElseIf fso.FileExists(icoSrc) Then
    If fso.GetFile(icoSrc).Size <> fso.GetFile(icoLocal).Size Then fso.CopyFile icoSrc, icoLocal, True  ' logo updates
End If
If fso.FileExists(icoLocal) Then
    wantIcon = icoLocal & ",0"
    firstFix = Not fso.FileExists(icoFlag)
    iconChanged = False
    lnkDirs = Array(shell.SpecialFolders("Desktop"), _
        shell.ExpandEnvironmentStrings("%APPDATA%") & "\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar")
    For Each ld In lnkDirs
        If fso.FolderExists(ld) Then
            Set deskFolder = fso.GetFolder(ld)
            For Each f In deskFolder.Files
                If LCase(fso.GetExtensionName(f.Name)) = "lnk" Then
                    Set lnk = shell.CreateShortcut(f.Path)
                    isOurs = ((InStr(LCase(lnk.Arguments), "field-agent") > 0) And (InStr(LCase(lnk.Arguments), "launcher.vbs") > 0)) _
                          Or (InStr(LCase(lnk.TargetPath), "hdsign_field_agent") > 0)
                    If isOurs And ((lnk.IconLocation <> wantIcon) Or firstFix) Then
                        lnk.IconLocation = wantIcon
                        lnk.Save
                        iconChanged = True
                    End If
                End If
            Next
        End If
    Next
    If iconChanged Then shell.Run "ie4uinit.exe -show", 0, False
    If firstFix Then fso.CreateTextFile(icoFlag, True).Close
End If
Err.Clear
On Error Goto 0

' --- 0. Already-open guard ----------------------------------------------
' 사이드바(우리 --user-data-dir 의 브라우저) 가 이미 떠 있으면 새로 안 띄우고
' 에이전트도 안 건드리고 그냥 종료. (두 번 실행해도 안전.)
Dim wmi, procs, proc
On Error Resume Next
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
If Err.Number = 0 Then
    Set procs = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe' OR Name='vivaldi.exe'")
    For Each proc In procs
        If Not IsNull(proc.CommandLine) Then
            If InStr(proc.CommandLine, "HDSignFieldViewer") > 0 And InStr(proc.CommandLine, "--app=") > 0 Then
                WScript.Quit 0
            End If
        End If
    Next
End If
Err.Clear
On Error Goto 0

' --- 1. Health check the local agent (port 17345) -----------------------
Dim isAlive, http
isAlive = False
On Error Resume Next
Set http = CreateObject("MSXML2.XMLHTTP")
http.Open "GET", "http://127.0.0.1:17345/health", False
http.Send
If Err.Number = 0 And http.Status = 200 Then isAlive = True
Err.Clear
On Error Goto 0

If Not isAlive Then
    ' 에이전트가 안 떠 있는 지금만 네트워크 마스터 → 로컬 복사본으로 갱신(떠 있으면 로컬
    ' .exe 가 잠겨서 복사 실패하므로 시도 안 함 — 그 경우 어차피 이미 실행 중이라 이 블록을
    ' 안 탄다). 네트워크 접근 불가/복사 실패면 직전 로컬 복사본 그대로 실행(워처와 동일).
    On Error Resume Next
    If Not fso.FolderExists(profileDir) Then fso.CreateFolder(profileDir)
    If Not fso.FolderExists(binDir) Then fso.CreateFolder(binDir)
    If fso.FileExists(agentExeNet) Then fso.CopyFile agentExeNet, agentExe, True
    ' 디버그 .exe 도 같이 로컬로 — 디버그 바로가기가 로컬 복사본을 가리키는 경우 대비(있으면).
    If fso.FileExists(scriptDir & "\hdsign_field_agent_debug.exe") Then _
        fso.CopyFile scriptDir & "\hdsign_field_agent_debug.exe", binDir & "\hdsign_field_agent_debug.exe", True
    ' ★ config.json 도 .exe 옆(=binDir)으로 복사 — frozen 에이전트는 sys.executable 옆의
    '   config.json 을 읽으므로, 안 옮기면 DEFAULT_CONFIG(틀린 network_customer_base) 로 떨어져
    '   "거래처 폴더를 찾지 못했습니다" 가 난다. 매번 덮어써서 네트워크 config 변경 자동 전파.
    '   (PC별 오버라이드 config.local.json 은 %LOCALAPPDATA%\HDSignFieldViewer\ 에 그대로 — 영향 없음.)
    If fso.FileExists(scriptDir & "\config.json") Then _
        fso.CopyFile scriptDir & "\config.json", binDir & "\config.json", True
    Err.Clear
    On Error Goto 0

    If Not fso.FileExists(agentExe) Then
        If fso.FileExists(agentExeNet) Then
            ' 로컬 복사가 실패했지만 네트워크엔 있다 — 마지막 수단으로 네트워크에서 직접 실행
            ' (이 경우만 네트워크 .exe 가 잠긴다. 다음 배포 전에 사이드바를 닫아야 함.)
            agentExe = agentExeNet
        Else
            MsgBox "hdsign_field_agent.exe not found:" & vbCrLf & agentExeNet, 16, "HD Sign"
            WScript.Quit 1
        End If
    End If
    ' BelowNormal 우선순위로 — 현장 PC(저사양) 에서 포그라운드 작업(복사/붙여넣기·FlexiSIGN
    ' 등) 이 백그라운드 에이전트와 CPU 를 다투지 않게. /b = 새 콘솔창 없이.
    shell.Run "cmd /c start """" /belownormal /b """ & agentExe & """", 0, False
    WScript.Sleep 1500                            ' let the bootloader bind the port
End If

' --- 2. Locate a Chromium browser --------------------------------------
Dim pf, pfx86, lad
pf   = shell.ExpandEnvironmentStrings("%ProgramFiles%")
pfx86 = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%")
lad  = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")

Dim browserPaths, browserExe, p
browserPaths = Array( _
    pf    & "\Google\Chrome\Application\chrome.exe", _
    pfx86 & "\Google\Chrome\Application\chrome.exe", _
    lad   & "\Google\Chrome\Application\chrome.exe", _
    pfx86 & "\Microsoft\Edge\Application\msedge.exe", _
    pf    & "\Microsoft\Edge\Application\msedge.exe", _
    pf    & "\BraveSoftware\Brave-Browser\Application\brave.exe", _
    pfx86 & "\BraveSoftware\Brave-Browser\Application\brave.exe", _
    lad   & "\BraveSoftware\Brave-Browser\Application\brave.exe", _
    pf    & "\Vivaldi\Application\vivaldi.exe", _
    lad   & "\Vivaldi\Application\vivaldi.exe" _
)
browserExe = ""
For Each p In browserPaths
    If fso.FileExists(p) Then
        browserExe = p
        Exit For
    End If
Next

' --- 3a. No Chromium browser → open in the default browser, no auto-stop ---
' (창 닫힘 감지가 불가능 → 에이전트가 백그라운드로 남음. Chrome/Edge 설치 권장.)
If browserExe = "" Then
    shell.Run "cmd /c start """" """ & sidebarUrl & """", 0, False
    WScript.Quit 0
End If

' --- 3b. 모니터 작업영역(작업표시줄 제외, DPI 배율 반영)에 맞춰 우측 도킹 ----
' 예전엔 --window-size=420,1080 --window-position=1500,0 으로 1920x1080·100% 배율을
' 가정했더니, DPI 배율(125/150%) 이나 작은 화면에선 우측이 잘려서 열리고 아래도 넘쳤다.
' PowerShell 로 PrimaryScreen.WorkingArea 를 받아 와서 폭은 사이드바 고정, 높이/위치는
' 그 화면에 딱 맞춘다. (DPI-unaware 프로세스라 논리픽셀 → Chrome 의 --window-* 단위와 일치.)
Dim sidebarW, winW, winH, winX, winY, geomTmp, geomCmd, geomTf, geomLine, geomParts
sidebarW = 420
winW = sidebarW : winH = 720 : winX = 1500 : winY = 0   ' 폴백(측정 실패 시)
On Error Resume Next
geomTmp = shell.ExpandEnvironmentStrings("%TEMP%") & "\hdsign_field_geom.txt"
If fso.FileExists(geomTmp) Then fso.DeleteFile geomTmp
geomCmd = "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command " _
    & """Add-Type -AssemblyName System.Windows.Forms; $w=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; " _
    & "Set-Content -LiteralPath '" & geomTmp & "' -Value ('{0} {1} {2} {3}' -f $w.Width,$w.Height,$w.X,$w.Y)"""
shell.Run geomCmd, 0, True
If fso.FileExists(geomTmp) Then
    Set geomTf = fso.OpenTextFile(geomTmp, 1)
    geomLine = geomTf.ReadLine
    geomTf.Close
    geomParts = Split(Trim(geomLine), " ")
    If UBound(geomParts) >= 3 Then
        winW = sidebarW
        winH = CLng(geomParts(1))
        winX = CLng(geomParts(0)) + CLng(geomParts(2)) - sidebarW
        winY = CLng(geomParts(3))
    End If
    fso.DeleteFile geomTmp
End If
Err.Clear
On Error Goto 0

' --- 3c. Open the sidebar and WAIT for it to close ----------------------
' --user-data-dir 가 새 프로필이라 여기서 띄운 브라우저 프로세스가 메인 → 창 닫을
' 때까지 살아 있음. 'cmd /c start "" /belownormal /wait' 가 그 브라우저 종료까지
' 기다리므로 shell.Run(..., True) 도 그때까지 블록 → "창 닫으면 에이전트 종료" 흐름 유지.
'   ▸ /belownormal : 현장 PC(저사양)에서 포그라운드 작업(복사·붙여넣기·FlexiSIGN 등)이
'                    사이드바 크롬과 CPU 경쟁하지 않게. 자식(렌더러/GPU)도 이 우선순위 상속.
'   ▸ 가벼운 플래그 : 백그라운드 네트워킹/번역/미디어라우터/컴포넌트업데이트/sync 끄고
'                    렌더러 프로세스 1개로 제한 → 메모리·CPU 절약.
Dim browserArgs, lightFlags
lightFlags = "--no-first-run --no-default-browser-check --disable-sync --disable-extensions" _
    & " --disable-background-networking --disable-component-update --disable-domain-reliability" _
    & " --renderer-process-limit=1" _
    & " --disable-features=Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,CalculateNativeWinOcclusion"
browserArgs = "--app=" & sidebarUrl _
    & " --user-data-dir=""" & profileDir & """" _
    & " " & lightFlags _
    & " --window-size=" & winW & "," & winH & " --window-position=" & winX & "," & winY
shell.Run "cmd /c start """" /belownormal /wait """ & browserExe & """ " & browserArgs, 0, True

' --- 4. Sidebar closed → stop the agent ---------------------------------
shell.Run "taskkill /F /T /IM hdsign_field_agent.exe", 0, True
shell.Run "taskkill /F /T /IM hdsign_field_agent_debug.exe", 0, True
