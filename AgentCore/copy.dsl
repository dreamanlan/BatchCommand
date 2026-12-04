script(main)
{
	curdir = get_script_directory();
	cd(curdir);
	file_echo(true);

	copy_files("bin/Debug/net9.0", "../../WebAgent/webagent/managed","AgentCore.*");
	// Lucene codecs (separate nuget package since 4.8-beta) and the WinRT
	// projections TextCopy probes at runtime (deps references).
	copy_files("bin/Debug/net9.0", "../../WebAgent/webagent/managed","Lucene.Net.Codecs.*");
	copy_files("bin/Debug/net9.0", "../../WebAgent/webagent/managed","Microsoft.Windows.SDK.NET.*");
	copy_files("bin/Debug/net9.0", "../../WebAgent/webagent/managed","WinRT.Runtime.*");
	// SharpHook for the desktop_* input APIs: the managed assembly plus the native
	// library of every RID (copy_files skips sub folders, copy_directory includes them).
	copy_files("bin/Debug/net9.0", "../../WebAgent/webagent/managed","SharpHook.*");
	copy_dir("bin/Debug/net9.0/runtimes/win-x64", "../../WebAgent/webagent/managed/runtimes/win-x64", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/win-x86", "../../WebAgent/webagent/managed/runtimes/win-x86", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/win-arm64", "../../WebAgent/webagent/managed/runtimes/win-arm64", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/osx-x64", "../../WebAgent/webagent/managed/runtimes/osx-x64", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/osx-arm64", "../../WebAgent/webagent/managed/runtimes/osx-arm64", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/maccatalyst-x64", "../../WebAgent/webagent/managed/runtimes/maccatalyst-x64", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/maccatalyst-arm64", "../../WebAgent/webagent/managed/runtimes/maccatalyst-arm64", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/linux-x64", "../../WebAgent/webagent/managed/runtimes/linux-x64", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/linux-arm64", "../../WebAgent/webagent/managed/runtimes/linux-arm64", "*uiohook*");
	copy_dir("bin/Debug/net9.0/runtimes/linux-arm", "../../WebAgent/webagent/managed/runtimes/linux-arm", "*uiohook*");
	// DeskBridgeWin (Windows-only bridge for screen capture and control access) is loaded from
	// its own sub folder at runtime; it carries a runtimes folder with native libraries.
	copy_dir("../DeskBridgeWin/bin/Debug/net9.0-windows10.0.19041.0", "../../WebAgent/webagent/managed/DeskBridgeWin", "*");
	copy_dir("../DeskBridgeWin/bin/Debug/net9.0-windows10.0.19041.0/runtimes", "../../WebAgent/webagent/managed/DeskBridgeWin/runtimes", "*");
	// Self-signed https cert setup script for the webserver (standalone, run manually or via launch_process_with_admin).
	copy_files(".", "../../WebAgent/webagent", "ssl_selfsign_setup.ps1");

	if (arg_num() <= 1) {
		echo("press any key ...");
		read();
	};
	return(0);
};
