script(main)
{
    curdir = get_script_directory();
    cd(curdir);
    file_echo(true);

    // Windows-only bridge for screen capture and control access; the host loads it at runtime
    // from its own sub folder. copy_dir includes sub folders such as runtimes.
    copy_dir("bin/Debug/net9.0-windows10.0.19041.0", "../../WebAgent/webagent/managed/DeskBridgeWin", "*");

    if (arg_num() <= 1) {
        echo("press any key ...");
        read();
    };
    return(0);
};
