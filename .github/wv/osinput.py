import sys, time, pyautogui
pyautogui.PAUSE = 0.05
a = sys.argv[1:]
if a[0] == 'click': pyautogui.click(int(a[1]), int(a[2]))
elif a[0] == 'type': pyautogui.write(a[1], interval=0.02)
elif a[0] == 'press': pyautogui.press(a[1])
elif a[0] == 'hotkey': pyautogui.hotkey(*a[1:])
elif a[0] == 'focuswin':
    try:
        import pygetwindow as gw
        ws = [w for w in gw.getAllWindows() if 'Skein' in w.title or w.width > 800]
        if ws: ws[0].activate()
    except Exception as e: print('focus', e)
print(pyautogui.size())
