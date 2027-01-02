; 云杉启动器 · Inno Setup 5.6.1 (Unicode) 安装向导脚本（经典向导，右侧大图）
; 作者：FunnyBoxCute　唯一官网：https://fuhua0209.top
; 源码协议：GNU GPL-3.0（见仓库根目录 LICENSE）
;
; 编译（需 Inno Setup 5.6.1 Unicode 版的 ISCC.exe，便携解包亦可）：
;   ISCC.exe /DRuntimeDir="D:\云杉启动器\runtime" /DOutputDir="D:\云杉启动器\发布" spruce-installer.iss
;
; 说明：
;   - 默认安装到 {pf}\Spruce Launcher（C:\Program Files\Spruce Launcher），
;     在「选择目标位置」页可自定义安装目录。
;   - 默认 PrivilegesRequired=admin：安装包内嵌 requireAdministrator 清单，
;     启动时自动弹出 UAC 提权，避免向 Program Files 写入时出现「拒绝访问」。
;   - 经典向导：除欢迎页外所有页面右侧显示大图 wizard-right.bmp（164×314），
;     由 D:\下载\Win2K-松树林与太阳.png 右对齐裁切缩放而来。
;   - 安装目录内写入 installed.flag，启动器据此判断为安装版，数据改存到 %APPDATA%\.spruce。

#define MyAppName "云杉启动器"
#define MyAppVersion "1.2.6.1"
#define MyAppPublisher "FunnyBoxCute"
#define MyAppAuthor "FunnyBoxCute"
#define MyAppGitHub "FunnyBoxCute"
#define MyAppGitHubURL "https://github.com/FunnyBoxCute"
#define MyAppURL "https://fuhua0209.top"
#define MyAppExeName "SpruceLauncher.exe"

#ifndef RuntimeDir
  #define RuntimeDir "D:\云杉启动器\runtime"
#endif
#ifndef OutputDir
  #define OutputDir "D:\云杉启动器\发布"
#endif
#ifndef Privileges
  #define Privileges "admin"
#endif
#ifndef DefaultDir
  #define DefaultDir "{pf}\Spruce Launcher"
#endif

[Setup]
AppId={{8E6A2F7C-3B1D-4C5A-9F20-7D4E6A1B0C93}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
AppCopyright=Copyright (C) 2026 {#MyAppAuthor}. Licensed under GNU GPL-3.0.
VersionInfoCompany={#MyAppAuthor}
VersionInfoDescription={#MyAppName} 安装向导
VersionInfoProductName={#MyAppName}
VersionInfoVersion=1.2.6.1
VersionInfoProductVersion=1.2.6.1
VersionInfoCopyright=Copyright (C) 2026 {#MyAppAuthor}. GNU GPL-3.0.
DefaultDirName={#DefaultDir}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
DisableWelcomePage=yes
PrivilegesRequired={#Privileges}
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
InfoBeforeFile=author-info.txt
LicenseFile=..\..\LICENSE
OutputDir={#OutputDir}
#ifdef OutputName
OutputBaseFilename={#OutputName}
#else
OutputBaseFilename=云杉启动器-{#MyAppVersion}-安装程序
#endif
SetupIconFile=setup-icon.ico
UninstallDisplayIcon={app}\setup-icon.ico
UninstallDisplayName={#MyAppName} {#MyAppVersion}
WizardSmallImageFile=wizard-right.bmp
Compression=lzma2/normal
SolidCompression=yes
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.islu"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce

[Files]
Source: "{#RuntimeDir}\*"; DestDir: "{app}"; Excludes: ".spruce"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "installed.flag"; DestDir: "{app}"; Flags: ignoreversion
Source: "setup-icon.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "THIRD-PARTY-NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "wizard-right.bmp"; Flags: dontcopy

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\setup-icon.ico"; Comment: "{#MyAppName} · 原作者 GitHub：{#MyAppGitHub} · 唯一官网 {#MyAppURL}"
Name: "{group}\{cm:UninstallProgram,{#MyAppName}}"; Filename: "{uninstallexe}"
Name: "{commondesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\setup-icon.ico"; Tasks: desktopicon; Comment: "{#MyAppName} · 原作者 GitHub：{#MyAppGitHub} · 唯一官网 {#MyAppURL}"

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#MyAppName}}"; Flags: nowait postinstall skipifsilent
Filename: "{app}\{#MyAppExeName}"; Flags: nowait runhidden runasoriginaluser; Check: IsSilentInstall

[UninstallDelete]
Type: filesandordirs; Name: "{app}\.spruce"

[Code]
var
  AuthorLabel: TNewStaticText;
  RightImage: TBitmapImage;

function IsSilentInstall: Boolean;
begin
  { 自动更新静默安装结束时立即启动刚装好的新程序（默认以原始用户权限运行）：
    旧版启动器的重启脚本即便指向旧目录，也会因单实例锁被忽略，确保用户升级到新版。 }
  Result := WizardSilent;
end;

procedure InitializeWizard;
var
  ImgW, ImgH: Integer;
  FS: TFileStream;
begin
  { 右侧纵向松树林与太阳大图：所有向导页面均显示，右侧内容区自动让位 }
  ImgW := ScaleX(164);
  ImgH := WizardForm.NextButton.Top - 4;
  ExtractTemporaryFile('wizard-right.bmp');
  RightImage := TBitmapImage.Create(WizardForm);
  RightImage.Parent := WizardForm;
  RightImage.Left := WizardForm.ClientWidth - ImgW;
  RightImage.Top := 0;
  RightImage.Width := ImgW;
  RightImage.Height := ImgH;
  RightImage.Stretch := True;
  FS := TFileStream.Create(ExpandConstant('{tmp}\wizard-right.bmp'), 0);
  try
    RightImage.Bitmap.LoadFromStream(FS);
  finally
    FS.Free;
  end;
  WizardForm.OuterNotebook.Width := WizardForm.ClientWidth - ImgW;
  WizardForm.InnerNotebook.Width := WizardForm.OuterNotebook.Width - WizardForm.InnerNotebook.Left - ScaleX(12);

  { 所有页面底部、按钮上方整行显示原作者 GitHub 与唯一官网，避免与按钮重叠或被裁切 }
  AuthorLabel := TNewStaticText.Create(WizardForm);
  AuthorLabel.Parent := WizardForm;
  AuthorLabel.AutoSize := False;
  AuthorLabel.Left := 10;
  AuthorLabel.Height := WizardForm.NextButton.Height div 2;
  AuthorLabel.Width := WizardForm.ClientWidth - ImgW - 20;
  AuthorLabel.Caption := '原作者 GitHub：{#MyAppGitHub}　唯一官网：{#MyAppURL}';
  AuthorLabel.Font.Name := 'Microsoft YaHei';
  AuthorLabel.Font.Size := 7;
  AuthorLabel.Font.Color := $00666666;
  AuthorLabel.Top := WizardForm.NextButton.Top - (AuthorLabel.Height + 4);
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo,
  MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  Result := MemoDirInfo;
  if MemoTasksInfo <> '' then
    Result := Result + NewLine + NewLine + MemoTasksInfo;
  Result := Result + NewLine + NewLine + '原作者 GitHub：{#MyAppGitHub}（{#MyAppGitHubURL}）'
    + NewLine + '唯一官网：{#MyAppURL}' + NewLine + '开源协议：GNU GPL-3.0'
    + NewLine + '第三方许可与素材声明：安装目录 THIRD-PARTY-NOTICES.txt';
end;
