/* Test program: writes what it sees to %PROBE_OUT% (or probe-out.txt next to it) and exits
   with the code given after --exit. Used by the automated tests. */
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <stdio.h>
#include <wchar.h>

int wmain(int argc, wchar_t **argv)
{
    wchar_t out[4096], cwd[4096], self[4096], buf[4096];
    int code = 0;
    if (!GetEnvironmentVariableW(L"PROBE_OUT", out, 4096)) wcscpy(out, L"probe-out.txt");
    GetCurrentDirectoryW(4096, cwd);
    GetModuleFileNameW(NULL, self, 4096);
    FILE *f = _wfopen(out, L"w, ccs=UTF-8");
    if (!f) return 99;
    fwprintf(f, L"self=%ls\n", self);
    fwprintf(f, L"cwd=%ls\n", cwd);
    if (GetEnvironmentVariableW(L"EXEMERGER_DIR", buf, 4096)) fwprintf(f, L"dir=%ls\n", buf);
    if (GetEnvironmentVariableW(L"EXEMERGER_EXE", buf, 4096)) fwprintf(f, L"exe=%ls\n", buf);
    fwprintf(f, L"argc=%d\n", argc - 1);
    for (int i = 1; i < argc; i++) {
        fwprintf(f, L"arg=%ls\n", argv[i]);
        if (!wcscmp(argv[i], L"--exit") && i + 1 < argc) code = _wtoi(argv[i + 1]);
    }
    /* reports whether data files travelled with the program */
    fwprintf(f, L"data=%d\n", GetFileAttributesW(L"data\\config.json") != INVALID_FILE_ATTRIBUTES);
    fclose(f);
    for (int i = 1; i < argc; i++) if (!wcscmp(argv[i], L"--sleep") && i + 1 < argc) Sleep(_wtoi(argv[i + 1]));
    return code;
}
