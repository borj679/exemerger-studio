/*
 * ExeMerger Studio - native launcher stub
 *
 * Same idea as ExeMerger (https://github.com/Gnayoah/ExeMerger): an archive with
 * the program files travels inside a single executable; on start it is
 * extracted to a folder and the main program is launched.
 *
 * Layout of a built executable:
 *   [this stub][installer.zip][config (UTF-8 key=value lines)][trailer, 32 bytes]
 *
 * Trailer:  char magic[8] = "EXMRGSTB"
 *           uint64 zipOffset, uint64 zipSize
 *           uint32 configSize, uint32 formatVersion
 */
#define WIN32_LEAN_AND_MEAN
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <shellapi.h>
#include <commctrl.h>
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
#include <wchar.h>

#include "vendor/miniz.h"

#define TRAILER_SIZE 32
#define FORMAT_VERSION 1
#define MARKER_NAME L".exemerger-build"
#define MAX_ALSO 32

typedef struct {
    wchar_t name[256];
    wchar_t main[1024];
    wchar_t args[4096];
    wchar_t dir[32];
    wchar_t folder[1024];
    wchar_t mode[32];
    wchar_t show[16];
    wchar_t id[128];
    wchar_t cwd[16];   /* "package": the file's own folder; "inherit": where the .exe was opened (original ExeMerger) */
    int passArgs;
    int unique;
    int wait;
    int cleanup;
    int errors;
    int progress;
    /* files opened at the same time as the main program:
       "also=<n|h|m>|path[|workdir|args]" (workdir relative to the package, "." = its root) */
    int alsoCount;
    wchar_t also[MAX_ALSO][1024];
    wchar_t alsoDir[MAX_ALSO][1024];
    wchar_t alsoArgs[MAX_ALSO][2048];
    wchar_t alsoShow[MAX_ALSO];
} Config;

static Config g_cfg;
static HWND g_progressWnd = NULL;
static HWND g_progressBar = NULL;
static HWND g_progressLabel = NULL;

/* ------------------------------------------------------------------ utils */

static void Utf8ToWide(const char *src, int len, wchar_t *dst, int dstCount)
{
    int n = MultiByteToWideChar(CP_UTF8, 0, src, len, dst, dstCount - 1);
    if (n < 0) n = 0;
    if (n > dstCount - 1) n = dstCount - 1;
    dst[n] = 0;
}

static void ShowError(const wchar_t *msg, const wchar_t *detail)
{
    if (!g_cfg.errors) return;
    wchar_t text[4096];
    if (detail && detail[0])
        _snwprintf(text, 4095, L"%ls\n\n%ls", msg, detail);
    else
        _snwprintf(text, 4095, L"%ls", msg);
    text[4095] = 0;
    const wchar_t *title = g_cfg.name[0] ? g_cfg.name : L"ExeMerger";
    MessageBoxW(NULL, text, title, MB_OK | MB_ICONERROR | MB_SETFOREGROUND);
}

static void LastErrorText(wchar_t *buf, int count)
{
    DWORD err = GetLastError();
    buf[0] = 0;
    FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, NULL, err,
                   0, buf, count, NULL);
    if (!buf[0]) _snwprintf(buf, count, L"Error %lu", (unsigned long)err);
}

static int FileExists(const wchar_t *path)
{
    DWORD a = GetFileAttributesW(path);
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

static int DirExists(const wchar_t *path)
{
    DWORD a = GetFileAttributesW(path);
    return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
}

/* Creates every directory of an absolute path. */
static int MakeDirs(const wchar_t *path)
{
    wchar_t tmp[4096];
    size_t len = wcslen(path);
    if (len >= 4096) return 0;
    wcscpy(tmp, path);
    for (size_t i = 0; i < len; i++) {
        if ((tmp[i] == L'\\' || tmp[i] == L'/') && i > 0 && tmp[i - 1] != L':' && !(i < 2)) {
            wchar_t c = tmp[i];
            tmp[i] = 0;
            if (!DirExists(tmp)) CreateDirectoryW(tmp, NULL);
            tmp[i] = c;
        }
    }
    if (!DirExists(tmp)) CreateDirectoryW(tmp, NULL);
    return DirExists(tmp);
}

/* Deletes a directory tree. Returns 1 when the folder is gone. */
static int DeleteTree(const wchar_t *path)
{
    wchar_t pattern[4096];
    WIN32_FIND_DATAW fd;
    _snwprintf(pattern, 4095, L"%ls\\*", path);
    pattern[4095] = 0;
    HANDLE h = FindFirstFileW(pattern, &fd);
    if (h != INVALID_HANDLE_VALUE) {
        do {
            if (!wcscmp(fd.cFileName, L".") || !wcscmp(fd.cFileName, L"..")) continue;
            wchar_t child[4096];
            _snwprintf(child, 4095, L"%ls\\%ls", path, fd.cFileName);
            child[4095] = 0;
            if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)
                    RemoveDirectoryW(child);
                else
                    DeleteTree(child);
            } else {
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_READONLY)
                    SetFileAttributesW(child, FILE_ATTRIBUTE_NORMAL);
                DeleteFileW(child);
            }
        } while (FindNextFileW(h, &fd));
        FindClose(h);
    }
    RemoveDirectoryW(path);
    return !DirExists(path);
}

/* Files that were just closed can stay locked for a moment (antivirus, indexer): retry. */
static int DeleteTreeRetry(const wchar_t *path, int attempts)
{
    for (int i = 0; i < attempts; i++) {
        if (DeleteTree(path)) return 1;
        Sleep(120);
    }
    return 0;
}

static int Flag(const char *v) { return v[0] == '1' || v[0] == 't' || v[0] == 'y'; }

/* ----------------------------------------------------------------- config */

static void ParseConfig(const char *data, size_t size)
{
    memset(&g_cfg, 0, sizeof(g_cfg));
    wcscpy(g_cfg.dir, L"temp");
    wcscpy(g_cfg.folder, L"InstallerFiles");
    wcscpy(g_cfg.mode, L"clean");
    wcscpy(g_cfg.show, L"normal");
    wcscpy(g_cfg.main, L"installer.exe");
    g_cfg.errors = 1;

    size_t pos = 0;
    while (pos < size) {
        size_t end = pos;
        while (end < size && data[end] != '\n') end++;
        size_t lineLen = end - pos;
        if (lineLen > 0 && data[pos + lineLen - 1] == '\r') lineLen--;
        const char *line = data + pos;
        const char *eq = memchr(line, '=', lineLen);
        if (eq) {
            char key[64];
            size_t klen = (size_t)(eq - line);
            if (klen < sizeof(key)) {
                memcpy(key, line, klen);
                key[klen] = 0;
                const char *val = eq + 1;
                int vlen = (int)(lineLen - klen - 1);
                char flagBuf[8] = {0};
                memcpy(flagBuf, val, vlen < 7 ? vlen : 7);
                if (!strcmp(key, "name")) Utf8ToWide(val, vlen, g_cfg.name, 256);
                else if (!strcmp(key, "main")) Utf8ToWide(val, vlen, g_cfg.main, 1024);
                else if (!strcmp(key, "args")) Utf8ToWide(val, vlen, g_cfg.args, 4096);
                else if (!strcmp(key, "dir")) Utf8ToWide(val, vlen, g_cfg.dir, 32);
                else if (!strcmp(key, "folder")) Utf8ToWide(val, vlen, g_cfg.folder, 1024);
                else if (!strcmp(key, "mode")) Utf8ToWide(val, vlen, g_cfg.mode, 32);
                else if (!strcmp(key, "show")) Utf8ToWide(val, vlen, g_cfg.show, 16);
                else if (!strcmp(key, "id")) Utf8ToWide(val, vlen, g_cfg.id, 128);
                else if (!strcmp(key, "cwd")) Utf8ToWide(val, vlen, g_cfg.cwd, 16);
                else if (!strcmp(key, "passargs")) g_cfg.passArgs = Flag(flagBuf);
                else if (!strcmp(key, "unique")) g_cfg.unique = Flag(flagBuf);
                else if (!strcmp(key, "wait")) g_cfg.wait = Flag(flagBuf);
                else if (!strcmp(key, "cleanup")) g_cfg.cleanup = Flag(flagBuf);
                else if (!strcmp(key, "errors")) g_cfg.errors = Flag(flagBuf);
                else if (!strcmp(key, "progress")) g_cfg.progress = Flag(flagBuf);
                else if (!strcmp(key, "also") && g_cfg.alsoCount < MAX_ALSO && vlen > 2 && val[1] == '|') {
                    int i = g_cfg.alsoCount++;
                    g_cfg.alsoShow[i] = (wchar_t)val[0];
                    const char *f = val + 2, *end = val + vlen;
                    const char *bar1 = memchr(f, '|', (size_t)(end - f));
                    const char *pathEnd = bar1 ? bar1 : end;
                    Utf8ToWide(f, (int)(pathEnd - f), g_cfg.also[i], 1024);
                    if (bar1) {
                        const char *d = bar1 + 1;
                        const char *bar2 = memchr(d, '|', (size_t)(end - d));
                        const char *dirEnd = bar2 ? bar2 : end;
                        Utf8ToWide(d, (int)(dirEnd - d), g_cfg.alsoDir[i], 1024);
                        if (bar2) Utf8ToWide(bar2 + 1, (int)(end - bar2 - 1), g_cfg.alsoArgs[i], 2048);
                    }
                    for (wchar_t *p = g_cfg.also[i]; *p; p++) if (*p == L'/') *p = L'\\';
                    for (wchar_t *p = g_cfg.alsoDir[i]; *p; p++) if (*p == L'/') *p = L'\\';
                }
            }
        }
        pos = end + 1;
    }
    for (wchar_t *p = g_cfg.main; *p; p++) if (*p == L'/') *p = L'\\';
}

/* --------------------------------------------------------------- progress */

static LRESULT CALLBACK ProgressProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
    if (msg == WM_CLOSE) return 0;
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static void PumpMessages(void)
{
    MSG msg;
    while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}

static void ProgressOpen(void)
{
    if (!g_cfg.progress) return;
    INITCOMMONCONTROLSEX icc = { sizeof(icc), ICC_PROGRESS_CLASS };
    InitCommonControlsEx(&icc);
    WNDCLASSW wc = {0};
    wc.lpfnWndProc = ProgressProc;
    wc.hInstance = GetModuleHandleW(NULL);
    wc.hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_WAIT);
    wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    wc.lpszClassName = L"ExeMergerProgress";
    wc.hIcon = LoadIconW(wc.hInstance, MAKEINTRESOURCEW(1));
    RegisterClassW(&wc);

    UINT dpi = 96;
    HDC dc = GetDC(NULL);
    if (dc) { dpi = (UINT)GetDeviceCaps(dc, LOGPIXELSX); ReleaseDC(NULL, dc); }
#define S(v) MulDiv((v), (int)dpi, 96)
    int w = S(380), h = S(110);
    int x = (GetSystemMetrics(SM_CXSCREEN) - w) / 2;
    int y = (GetSystemMetrics(SM_CYSCREEN) - h) / 2;
    wchar_t title[300];
    _snwprintf(title, 299, L"%ls", g_cfg.name[0] ? g_cfg.name : L"ExeMerger");
    title[299] = 0;
    g_progressWnd = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_TOPMOST, wc.lpszClassName, title,
                                    WS_POPUP | WS_BORDER | WS_CAPTION, x, y, w, h,
                                    NULL, NULL, wc.hInstance, NULL);
    if (!g_progressWnd) return;
    NONCLIENTMETRICSW ncm = { sizeof(ncm) };
    SystemParametersInfoW(SPI_GETNONCLIENTMETRICS, sizeof(ncm), &ncm, 0);
    HFONT font = CreateFontIndirectW(&ncm.lfMessageFont);
    wchar_t label[320];
    _snwprintf(label, 319, L"Preparando %ls\x2026", title);
    label[319] = 0;
    g_progressLabel = CreateWindowExW(0, L"STATIC", label, WS_CHILD | WS_VISIBLE,
                                      S(16), S(14), w - S(32), S(20), g_progressWnd, NULL, wc.hInstance, NULL);
    SendMessageW(g_progressLabel, WM_SETFONT, (WPARAM)font, TRUE);
    g_progressBar = CreateWindowExW(0, PROGRESS_CLASSW, NULL, WS_CHILD | WS_VISIBLE,
                                    S(16), S(42), w - S(34), S(16), g_progressWnd, NULL, wc.hInstance, NULL);
    SendMessageW(g_progressBar, PBM_SETRANGE32, 0, 1000);
#undef S
    ShowWindow(g_progressWnd, SW_SHOWNORMAL);
    UpdateWindow(g_progressWnd);
    PumpMessages();
}

static void ProgressSet(uint64_t done, uint64_t total)
{
    if (!g_progressBar) return;
    int v = total ? (int)((done * 1000) / total) : 0;
    SendMessageW(g_progressBar, PBM_SETPOS, v, 0);
    PumpMessages();
}

static void ProgressClose(void)
{
    if (g_progressWnd) { DestroyWindow(g_progressWnd); g_progressWnd = NULL; g_progressBar = NULL; }
}

/* --------------------------------------------------------------- extract */

typedef struct { HANDLE h; } WriteCtx;

static size_t WriteCallback(void *opaque, mz_uint64 ofs, const void *buf, size_t n)
{
    (void)ofs;
    WriteCtx *ctx = (WriteCtx *)opaque;
    const char *p = (const char *)buf;
    size_t left = n;
    while (left) {
        DWORD chunk = left > 0x40000000 ? 0x40000000 : (DWORD)left, written = 0;
        if (!WriteFile(ctx->h, p, chunk, &written, NULL) || written == 0) return n - left;
        p += written;
        left -= written;
    }
    return n;
}

/* Turns a zip entry name into a safe relative Windows path. Returns 0 if unsafe. */
static int SafeRelativePath(const char *name, wchar_t *out, int outCount)
{
    Utf8ToWide(name, -1, out, outCount);
    for (wchar_t *p = out; *p; p++) if (*p == L'/') *p = L'\\';
    if (out[0] == L'\\' || wcschr(out, L':')) return 0;
    /* reject ".." components */
    const wchar_t *seg = out;
    while (*seg) {
        const wchar_t *end = wcschr(seg, L'\\');
        size_t len = end ? (size_t)(end - seg) : wcslen(seg);
        if (len == 2 && seg[0] == L'.' && seg[1] == L'.') return 0;
        if (!end) break;
        seg = end + 1;
    }
    return out[0] != 0;
}

static int ExtractAll(const void *zipData, size_t zipSize, const wchar_t *target, wchar_t *err, int errCount)
{
    mz_zip_archive zip;
    memset(&zip, 0, sizeof(zip));
    if (!mz_zip_reader_init_mem(&zip, zipData, zipSize, 0)) {
        _snwprintf(err, errCount, L"El contenido incrustado est\x00e1 da\x00f1" L"ado (zip no v\x00e1lido).");
        return 0;
    }
    mz_uint count = mz_zip_reader_get_num_files(&zip);
    uint64_t total = 0, done = 0;
    for (mz_uint i = 0; i < count; i++) {
        mz_zip_archive_file_stat st;
        if (mz_zip_reader_file_stat(&zip, i, &st)) total += st.m_uncomp_size;
    }
    ProgressOpen();
    int ok = 1;
    for (mz_uint i = 0; i < count && ok; i++) {
        mz_zip_archive_file_stat st;
        if (!mz_zip_reader_file_stat(&zip, i, &st)) continue;
        wchar_t rel[2048], full[4096];
        if (!SafeRelativePath(st.m_filename, rel, 2048)) continue;
        _snwprintf(full, 4095, L"%ls\\%ls", target, rel);
        full[4095] = 0;
        size_t fl = wcslen(full);
        if (fl && full[fl - 1] == L'\\') full[fl - 1] = 0;
        if (st.m_is_directory) { MakeDirs(full); continue; }
        wchar_t parent[4096];
        wcscpy(parent, full);
        wchar_t *slash = wcsrchr(parent, L'\\');
        if (slash) { *slash = 0; MakeDirs(parent); }
        SetFileAttributesW(full, FILE_ATTRIBUTE_NORMAL);
        HANDLE h = INVALID_HANDLE_VALUE;
        for (int attempt = 0; attempt < 40; attempt++) {
            h = CreateFileW(full, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
            if (h != INVALID_HANDLE_VALUE) break;
            DWORD e = GetLastError();
            /* a file that just ran can stay locked for a moment (antivirus scan) */
            if (e != ERROR_SHARING_VIOLATION && e != ERROR_ACCESS_DENIED && e != ERROR_LOCK_VIOLATION) break;
            Sleep(100);
            SetLastError(e);
        }
        if (h == INVALID_HANDLE_VALUE) {
            wchar_t le[512];
            LastErrorText(le, 512);
            _snwprintf(err, errCount, L"No se pudo escribir:\n%ls\n\n%ls", full, le);
            ok = 0;
            break;
        }
        WriteCtx ctx = { h };
        if (!mz_zip_reader_extract_to_callback(&zip, i, WriteCallback, &ctx, 0)) {
            _snwprintf(err, errCount, L"No se pudo extraer:\n%ls", rel);
            ok = 0;
        }
        CloseHandle(h);
        done += st.m_uncomp_size;
        ProgressSet(done, total);
    }
    mz_zip_reader_end(&zip);
    ProgressClose();
    return ok;
}

/* ------------------------------------------------------------- launching */

static const wchar_t *SkipArg0(const wchar_t *cmd)
{
    if (!cmd) return L"";
    if (*cmd == L'"') {
        cmd++;
        while (*cmd && *cmd != L'"') cmd++;
        if (*cmd == L'"') cmd++;
    } else {
        while (*cmd && *cmd != L' ' && *cmd != L'\t') cmd++;
    }
    while (*cmd == L' ' || *cmd == L'\t') cmd++;
    return cmd;
}

static int EndsWithI(const wchar_t *s, const wchar_t *suffix)
{
    size_t a = wcslen(s), b = wcslen(suffix);
    return a >= b && _wcsicmp(s + a - b, suffix) == 0;
}

static int ShowMode(void)
{
    if (!wcscmp(g_cfg.show, L"hidden")) return SW_HIDE;
    if (!wcscmp(g_cfg.show, L"min")) return SW_SHOWMINNOACTIVE;
    if (!wcscmp(g_cfg.show, L"max")) return SW_SHOWMAXIMIZED;
    return SW_SHOWNORMAL;
}

/* Opens a file of the package (program, script or any document) the way
   Explorer would. .ps1 goes through PowerShell. Returns the process handle
   when there is one. */
static BOOL StartFile(const wchar_t *path, const wchar_t *params, int show, const wchar_t *dirOverride, HANDLE *process)
{
    static wchar_t workDir[8192], file2[8192], params2[20000];
    if (dirOverride && dirOverride[0]) {
        wcsncpy(workDir, dirOverride, 8191);
    } else {
        wcsncpy(workDir, path, 8191);
        workDir[8191] = 0;
        { wchar_t *s = wcsrchr(workDir, L'\\'); if (s) *s = 0; }
    }
    workDir[8191] = 0;
    const wchar_t *runFile = path, *runParams = params;
    if (EndsWithI(path, L".ps1")) {
        _snwprintf(params2, 19999, L"-NoProfile -ExecutionPolicy Bypass -File \"%ls\" %ls", path, params ? params : L"");
        params2[19999] = 0;
        wcscpy(file2, L"powershell.exe");
        runFile = file2;
        runParams = params2;
    }
    SHELLEXECUTEINFOW sei;
    memset(&sei, 0, sizeof(sei));
    sei.cbSize = sizeof(sei);
    sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC;
    sei.lpVerb = L"open";
    sei.lpFile = runFile;
    sei.lpParameters = (runParams && runParams[0]) ? runParams : NULL;
    /* "inherit" keeps the current folder of the launcher, like the original ExeMerger */
    sei.lpDirectory = (dirOverride && dirOverride[0]) || wcscmp(g_cfg.cwd, L"inherit") ? workDir : NULL;
    sei.nShow = show;
    if (!ShellExecuteExW(&sei)) return FALSE;
    if (process) *process = sei.hProcess;
    else if (sei.hProcess) CloseHandle(sei.hProcess);
    return TRUE;
}

/* ------------------------------------------------------------------ main */

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE hPrev, LPWSTR cmdLine, int nShow)
{
    (void)hInst; (void)hPrev; (void)cmdLine; (void)nShow;
    g_cfg.errors = 1;

    static wchar_t selfPath[4096];
    DWORD n = GetModuleFileNameW(NULL, selfPath, 4096);
    if (!n || n >= 4096) { ShowError(L"No se pudo localizar el ejecutable.", NULL); return 1; }

    HANDLE file = CreateFileW(selfPath, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL,
                              OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE) { ShowError(L"No se pudo abrir el ejecutable.", NULL); return 1; }
    LARGE_INTEGER fsize;
    GetFileSizeEx(file, &fsize);
    if (fsize.QuadPart < TRAILER_SIZE) { CloseHandle(file); ShowError(L"Este ejecutable no contiene archivos.", NULL); return 1; }

    unsigned char trailer[TRAILER_SIZE];
    LARGE_INTEGER pos;
    pos.QuadPart = fsize.QuadPart - TRAILER_SIZE;
    DWORD got = 0;
    SetFilePointerEx(file, pos, NULL, FILE_BEGIN);
    if (!ReadFile(file, trailer, TRAILER_SIZE, &got, NULL) || got != TRAILER_SIZE ||
        memcmp(trailer, "EXMRGSTB", 8) != 0) {
        CloseHandle(file);
        ShowError(L"Este ejecutable no contiene archivos de ExeMerger.", NULL);
        return 1;
    }
    uint64_t zipOffset, zipSize;
    uint32_t configSize;
    memcpy(&zipOffset, trailer + 8, 8);
    memcpy(&zipSize, trailer + 16, 8);
    memcpy(&configSize, trailer + 24, 4);
    if (zipOffset + zipSize + configSize + TRAILER_SIZE != (uint64_t)fsize.QuadPart) {
        CloseHandle(file);
        ShowError(L"El ejecutable est\x00e1 incompleto o da\x00f1" L"ado.", NULL);
        return 1;
    }

    HANDLE mapping = CreateFileMappingW(file, NULL, PAGE_READONLY, 0, 0, NULL);
    const unsigned char *base = mapping ? (const unsigned char *)MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0) : NULL;
    if (!base) { CloseHandle(file); ShowError(L"No hay memoria suficiente para leer el contenido.", NULL); return 1; }

    ParseConfig((const char *)(base + zipOffset + zipSize), configSize);

    /* ---- resolve the extraction folder ---- */
    static wchar_t target[4096], baseDir[4096];
    baseDir[0] = 0;
    if (!wcscmp(g_cfg.dir, L"custom")) {
        ExpandEnvironmentStringsW(g_cfg.folder, target, 4096);
    } else {
        if (!wcscmp(g_cfg.dir, L"localappdata")) {
            ExpandEnvironmentStringsW(L"%LOCALAPPDATA%", baseDir, 4096);
        } else if (!wcscmp(g_cfg.dir, L"exedir")) {
            wcscpy(baseDir, selfPath);
            wchar_t *s = wcsrchr(baseDir, L'\\');
            if (s) *s = 0;
        } else {
            GetTempPathW(4096, baseDir);
        }
        size_t bl = wcslen(baseDir);
        if (bl && baseDir[bl - 1] == L'\\') baseDir[bl - 1] = 0;
        wchar_t expanded[1024];
        ExpandEnvironmentStringsW(g_cfg.folder, expanded, 1024);
        _snwprintf(target, 4095, L"%ls\\%ls", baseDir, expanded);
    }
    target[4095] = 0;
    { size_t tl = wcslen(target); while (tl > 3 && target[tl - 1] == L'\\') target[--tl] = 0; }
    if (g_cfg.unique) {
        size_t tl = wcslen(target);
        _snwprintf(target + tl, 4095 - tl, L"_%lu_%lu", (unsigned long)GetCurrentProcessId(), (unsigned long)GetTickCount());
    }

    /* ---- decide whether to extract ---- */
    wchar_t markerPath[4200], mainPath[8192];
    _snwprintf(markerPath, 4199, L"%ls\\%ls", target, MARKER_NAME);
    markerPath[4199] = 0;
    int needExtract = 1;
    int cache = !wcscmp(g_cfg.mode, L"cache");
    if (cache && !g_cfg.unique && FileExists(markerPath)) {
        HANDLE m = CreateFileW(markerPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
        if (m != INVALID_HANDLE_VALUE) {
            char buf[256] = {0};
            DWORD r = 0;
            ReadFile(m, buf, 255, &r, NULL);
            CloseHandle(m);
            wchar_t wid[256];
            Utf8ToWide(buf, (int)r, wid, 256);
            _snwprintf(mainPath, 8191, L"%ls\\%ls", target, g_cfg.main);
            mainPath[8191] = 0;
            if (g_cfg.id[0] && !wcscmp(wid, g_cfg.id) && FileExists(mainPath)) needExtract = 0;
        }
    }

    if (needExtract) {
        if (DirExists(target) && (cache || !wcscmp(g_cfg.mode, L"clean"))) {
            if (!DeleteTreeRetry(target, 12)) {
                /* Folder in use (an older copy is still running): use a fresh one. */
                size_t tl = wcslen(target);
                _snwprintf(target + tl, 4095 - tl, L"_%lu", (unsigned long)GetCurrentProcessId());
                DeleteTree(target);
                _snwprintf(markerPath, 4199, L"%ls\\%ls", target, MARKER_NAME);
            }
        }
        if (!MakeDirs(target)) {
            wchar_t le[512];
            LastErrorText(le, 512);
            wchar_t msg[4600];
            _snwprintf(msg, 4599, L"No se pudo crear la carpeta:\n%ls", target);
            ShowError(msg, le);
            return 1;
        }
        static wchar_t err[8192];
        err[0] = 0;
        if (!ExtractAll(base + zipOffset, (size_t)zipSize, target, err, 8191)) {
            ShowError(L"No se pudieron extraer los archivos.", err);
            return 1;
        }
        if (cache && g_cfg.id[0]) {
            HANDLE m = CreateFileW(markerPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_HIDDEN, NULL);
            if (m != INVALID_HANDLE_VALUE) {
                char buf[512];
                int len = WideCharToMultiByte(CP_UTF8, 0, g_cfg.id, -1, buf, 511, NULL, NULL);
                DWORD w = 0;
                if (len > 1) WriteFile(m, buf, (DWORD)(len - 1), &w, NULL);
                CloseHandle(m);
            }
        }
    }
    UnmapViewOfFile(base);
    CloseHandle(mapping);
    CloseHandle(file);

    /* ---- launch ---- */
    _snwprintf(mainPath, 8191, L"%ls\\%ls", target, g_cfg.main);
    mainPath[8191] = 0;
    if (!FileExists(mainPath)) {
        ShowError(L"No se encontr\x00f3 el programa principal dentro del paquete:", mainPath);
        return 1;
    }

    SetEnvironmentVariableW(L"EXEMERGER_EXE", selfPath);
    SetEnvironmentVariableW(L"EXEMERGER_DIR", target);

    /* fixed arguments may use %EXEMERGER_DIR% and other variables */
    static wchar_t fixedArgs[8192], params[16384];
    ExpandEnvironmentStringsW(g_cfg.args, fixedArgs, 8191);
    fixedArgs[8191] = 0;
    const wchar_t *passed = g_cfg.passArgs ? SkipArg0(GetCommandLineW()) : L"";
    _snwprintf(params, 16383, L"%ls%ls%ls", fixedArgs, (fixedArgs[0] && passed[0]) ? L" " : L"", passed);
    params[16383] = 0;

    /* the main program first, then the files that open at the same time */
    HANDLE mainProcess = NULL;
    if (!StartFile(mainPath, params, ShowMode(), NULL, &mainProcess)) {
        wchar_t le[512];
        LastErrorText(le, 512);
        wchar_t msg[8800];
        _snwprintf(msg, 8799, L"No se pudo iniciar:\n%ls", mainPath);
        ShowError(msg, le);
        return 1;
    }

    HANDLE extras[MAX_ALSO];
    int extraCount = 0;
    for (int i = 0; i < g_cfg.alsoCount; i++) {
        static wchar_t extraPath[8192], extraDir[8192], extraArgs[8192];
        _snwprintf(extraPath, 8191, L"%ls\\%ls", target, g_cfg.also[i]);
        extraPath[8191] = 0;
        if (!FileExists(extraPath)) {
            ShowError(L"No se encontr\x00f3 este archivo dentro del paquete:", extraPath);
            continue;
        }
        extraDir[0] = 0;
        if (g_cfg.alsoDir[i][0]) {
            if (!wcscmp(g_cfg.alsoDir[i], L".")) wcscpy(extraDir, target);
            else _snwprintf(extraDir, 8191, L"%ls\\%ls", target, g_cfg.alsoDir[i]);
            extraDir[8191] = 0;
        }
        ExpandEnvironmentStringsW(g_cfg.alsoArgs[i], extraArgs, 8191);
        extraArgs[8191] = 0;
        int show = g_cfg.alsoShow[i] == L'h' ? SW_HIDE : g_cfg.alsoShow[i] == L'm' ? SW_SHOWMINNOACTIVE : SW_SHOWNORMAL;
        HANDLE h = NULL;
        if (!StartFile(extraPath, extraArgs, show, extraDir, &h)) {
            wchar_t le[512];
            LastErrorText(le, 512);
            static wchar_t msg[8800];
            _snwprintf(msg, 8799, L"No se pudo abrir:\n%ls", extraPath);
            msg[8799] = 0;
            ShowError(msg, le);
            continue;
        }
        if (h) extras[extraCount++] = h;
    }

    DWORD exitCode = 0;
    if (g_cfg.wait && mainProcess) {
        WaitForSingleObject(mainProcess, INFINITE);
        GetExitCodeProcess(mainProcess, &exitCode);
        CloseHandle(mainProcess);
        if (g_cfg.cleanup) {
            /* the other files may still be using the folder */
            for (int i = 0; i < extraCount; i++) WaitForSingleObject(extras[i], INFINITE);
            DeleteTreeRetry(target, 25);
        }
    } else if (mainProcess) {
        CloseHandle(mainProcess);
    }
    for (int i = 0; i < extraCount; i++) CloseHandle(extras[i]);
    return (int)exitCode;
}
