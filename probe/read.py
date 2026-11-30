import ctypes, os, time
from ctypes import wintypes
k = ctypes.windll.kernel32
h = k.GetStdHandle(-10)
k.SetConsoleMode(h, 0x208)  # WINDOW_INPUT | VIRTUAL_TERMINAL_INPUT, as Win32-OpenSSH's raw mode
log = open(os.environ['OUT'], 'w', encoding='utf-8')
print('READY', flush=True)
buf = ctypes.create_unicode_buffer(1024); n = wintypes.DWORD(); t0 = time.perf_counter(); end = time.time() + 12
while time.time() < end:
    if k.WaitForSingleObject(h, 200) != 0: continue
    if not k.ReadConsoleW(h, buf, 1024, ctypes.byref(n), None): continue
    if n.value: log.write('%.1fms %r\n' % ((time.perf_counter() - t0) * 1000, buf.value[:n.value])); log.flush()
