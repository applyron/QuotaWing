// Windows starts CODEX_CLI_PATH directly. Preserve the original argument tail
// and inherited stdio, without invoking cmd.exe or parsing a shell command.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>
#include <stdlib.h>

int wmain(int argc, wchar_t **argv) {
    if (argc == 7 && !wcscmp(argv[1], L"--open-desktop")) {
        if (GetFileAttributesW(argv[3]) != INVALID_FILE_ATTRIBUTES &&
            GetFileAttributesW(argv[4]) != INVALID_FILE_ATTRIBUTES &&
            GetFileAttributesW(argv[5]) != INVALID_FILE_ATTRIBUTES &&
            !_wgetenv(L"CODEX_HOME")) {
            SetEnvironmentVariableW(L"QUOTAWING_SYSTEM_CLI", argv[3]);
            SetEnvironmentVariableW(L"QUOTAWING_DESKTOP_NODE", argv[4]);
            SetEnvironmentVariableW(L"QUOTAWING_DESKTOP_RELAY", argv[5]);
            SetEnvironmentVariableW(L"CODEX_CLI_PATH", argv[6]);
        }
        STARTUPINFOW startup = {0};
        PROCESS_INFORMATION child = {0};
        startup.cb = sizeof(startup);
        if (!CreateProcessW(argv[2], NULL, NULL, NULL, FALSE, 0,
                            NULL, NULL, &startup, &child)) return 1;
        CloseHandle(child.hThread);
        CloseHandle(child.hProcess);
        return 0;
    }
    const wchar_t *cli = _wgetenv(L"QUOTAWING_SYSTEM_CLI");
    const wchar_t *node = _wgetenv(L"QUOTAWING_DESKTOP_NODE");
    const wchar_t *relay = _wgetenv(L"QUOTAWING_DESKTOP_RELAY");
    if (!cli || !node || !relay) return 1;

    int shared = 0;
    for (int i = 1; i < argc; ++i) {
        const wchar_t *arg = argv[i];
        if (!wcscmp(arg, L"app-server") && !shared) {
            shared = 1;
        } else if (!wcscmp(arg, L"-c") || !wcscmp(arg, L"--config") ||
                   !wcscmp(arg, L"--enable") || !wcscmp(arg, L"--disable") ||
                   !wcscmp(arg, L"--log-dir")) {
            if (++i >= argc) shared = 0;
        } else if (!wcscmp(arg, L"--plugin-mcp-launch-cwd") || !wcscmp(arg, L"--mcp-launch-cwd")) {
            i += 3;
            if (i >= argc) shared = 0;
        } else if (wcscmp(arg, L"--analytics-default-enabled") && wcscmp(arg, L"--strict-config") &&
                   wcsncmp(arg, L"--config=", 9) && wcsncmp(arg, L"--enable=", 9) &&
                   wcsncmp(arg, L"--disable=", 10) && wcsncmp(arg, L"--log-dir=", 10)) {
            shared = 0;
            break;
        }
    }
    const wchar_t *tail = GetCommandLineW();
    if (*tail == L'"') {
        tail = wcschr(tail + 1, L'"');
        if (!tail) return 1;
        ++tail;
    } else {
        tail += wcscspn(tail, L" \t");
    }
    static wchar_t command[32768];
    int n = shared ? swprintf(command, 32768, L"\"%ls\" \"%ls\" \"%ls\" windows%ls", node, relay, cli, tail)
                   : swprintf(command, 32768, L"\"%ls\"%ls", cli, tail);
    if (n < 0 || n >= 32767) return 1;
    STARTUPINFOW info = {0};
    PROCESS_INFORMATION proc = {0};
    info.cb = sizeof(info);
    info.dwFlags = STARTF_USESTDHANDLES;
    info.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    info.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    info.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    HANDLE job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) return 1;
    if (!CreateProcessW(shared ? node : cli, command, NULL, NULL, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED,
                        NULL, NULL, &info, &proc)) return 1;
    if (!AssignProcessToJobObject(job, proc.hProcess) || ResumeThread(proc.hThread) == (DWORD)-1) {
        TerminateProcess(proc.hProcess, 1);
        return 1;
    }
    CloseHandle(proc.hThread);
    WaitForSingleObject(proc.hProcess, INFINITE);
    DWORD code = 1;
    GetExitCodeProcess(proc.hProcess, &code);
    CloseHandle(proc.hProcess);
    CloseHandle(job);
    return (int)code;
}
