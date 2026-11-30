#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""probe/fw-re/scan_dispatch.py — 用字节模式定位 HID 命令分发链 (纯标准库, 只读).

思路: HID 命令分发器必然对 [1] 字节做一系列 compare。ARMv6-M Thumb-1 的
`CMP Rn,#imm8` 编码固定为 00101 Rn imm8 (= w & 0xF800 == 0x2800), 所以
已知命令码 0x02/0x11/0x15/0x17/0x18/0xAB/0xF0 ... 的立即数会原样出现在代码里。
把同一 64 字节窗口内出现 >=N 个不同命令码的位置找出来, 就是候选分发链。

同时扫描:
  - CMP Rn,Rm  (0100001010 Rm Rn, w & 0xFFC0 == 0x4280)
  - TBB/TBH [PC,Rm] 跳转表引导 (0xE8Dx / 0xE8Fx 一类, 低置信, 仅作线索)

输出: 文本表 + probe/fw-re/scan_dispatch.json
红线: 只读 firmware/extracted/, 不碰硬件, 不改 app/。
"""
import hashlib
import json
import os
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
BIN = os.path.join(ROOT, 'firmware', 'extracted', 'SN32F240B_32.bin')
OUT = os.path.join(ROOT, 'probe', 'fw-re', 'scan_dispatch.json')

CODE_LO, CODE_HI = 0x0000, 0x8000   # 代码+常量区 (0x8000 之后是描述符/表/默认区)
WINDOW = 64                          # 聚类窗口 (字节)
MIN_KINDS = 4                        # 窗口内至少出现几种不同命令码才算候选

# 抓包已确认/疑似出现过的 [1] 命令码
CMDS = {
    0x02: '会话状态/收尾',
    0x04: '(疑似) [0] 通道字本身',
    0x05: '只读查询 (应答 [4] 随机)',
    0x0A: '未知名',
    0x11: '键位段',
    0x13: '灯效段',
    0x15: '宏库段',
    0x17: '宏参数段 (首字节 0x0a)',
    0x18: '心跳',
    0x19: '未知名',
    0xAB: '握手',
    0xF0: '宏提交',
}


def u16(img, off):
    return img[off] | (img[off + 1] << 8)


def scan_cmp_imm(img):
    out = []
    for a in range(CODE_LO, CODE_HI - 1, 2):
        w = u16(img, a)
        if (w & 0xF800) == 0x2800:
            out.append((a, (w >> 8) & 7, w & 0xFF))
    return out


def scan_cmp_reg(img):
    out = []
    for a in range(CODE_LO, CODE_HI - 1, 2):
        w = u16(img, a)
        if (w & 0xFFC0) == 0x4280:
            out.append((a, w & 7, (w >> 3) & 7))
    return out


def scan_jump_table_bootstrap(img):
    """TBB/TBH [PC,Rm] 引导: 0xE8Dx / 0xE8Fx 形态 (低置信线索)."""
    out = []
    for a in range(CODE_LO, CODE_HI - 1, 2):
        w = u16(img, a)
        if (w & 0xFFE0) in (0xE8D0, 0xE8F0):
            out.append(a)
    return out


def decode_bl(img, a):
    """若 a 处是 Thumb BL/BLX(32-bit), 返回目标地址; 否则 None."""
    w1, w2 = u16(img, a), u16(img, a + 2)
    if (w1 & 0xF800) != 0xF000 or (w2 & 0xD000) != 0xD000:
        return None
    s = (w1 >> 10) & 1
    j1 = (w2 >> 13) & 1
    j2 = (w2 >> 11) & 1
    i1 = 0 if (j1 ^ s) else 1
    i2 = 0 if (j2 ^ s) else 1
    imm = (s << 24) | (i1 << 23) | (i2 << 22) | ((w1 & 0x3FF) << 12) | ((w2 & 0x7FF) << 1)
    if s:
        imm -= 1 << 25
    return (a + 4 + imm) & 0xFFFFFFFF


def scan_calls(img):
    """全代码区 BL 扫描 -> {目标: [调用点]}"""
    calls = {}
    a = CODE_LO
    while a < CODE_HI - 3:
        t = decode_bl(img, a)
        if t is not None:
            calls.setdefault(t, []).append(a)
            a += 4
        else:
            a += 2
    return calls


# --- 手工解出的分发表 (0x513E, switch on r4)。每行: 命令码, CMP 位置, handler 入口 ---
DISPATCH = [
    (0x05, 0x5152, 0x5198), (0x10, 0x5156, 0x519C), (0x11, 0x515A, 0x51A0),
    (0x12, 0x515E, 0x51AE), (0x13, 0x514C, 0x51B2), (0x14, 0x5164, 0x51C0),
    (0x15, 0x5168, 0x51C4), (0x16, 0x516C, 0x51D2), (0x17, 0x5146, 0x51D6),
    (0x18, 0x5178, 0x51F0), (0x19, 0x517C, 0x5200), (0xAB, 0x5180, 0x51E4),
    (0xE0, 0x5184, 0x51EC), (0xF0, 0x5172, 0x5210), (0xF1, 0x518A, 0x5218),
    (0xF2, 0x518E, 0x521C), (0xF3, 0x5192, 0x5220),
]

# handler 里传给 section_write 的固定目标常量 (从 LDR 文字池解出)
HANDLER_TARGET = {0x11: 0x930F, 0x13: 0x97BC, 0x15: 0xA3FC, 0x17: 0x90BC}

# 第二相位 switch (0x530E, switch on r5=cmd) 解出的每命令参数:
#   (cmd, 上限类型参数, flash 基址, 长度取值, 模式 r2, 是否清 pending 位)
#   长度 "cnt+1" = 主机块数+1 (含段头), "cnt" = 仅数据块; 模式 1 = 读, 2 = 写
SECOND_PHASE = [
    (0x05, 0x02, 0x9000, 'cnt+1', 1, False),
    (0x10, 0x0A, 0x90C0, 'cnt+1', 1, False),
    (0x11, 0x0A, 0x90C0, 'cnt', 2, True),
    (0x12, 0x14, 0x9340, 'cnt+1', 1, False),
    (0x13, 0x14, 0x9340, 'cnt', 2, True),
    (0x14, 0x30, 0x97C0, 'cnt+1', 1, False),
    (0x15, 0x31, 0x97C0, 'cnt', 2, True),
    (0x16, 0x01, 0x9080, 'cnt+1', 1, False),
    (0x17, 0x01, 0x9080, 'cnt', 2, True),
]

# --- T3: 默认键码表与动作类型分派 (0x8888 / 0x8878 / 0x2232) ---
# 默认键码表: 扫描槽 -> {正常码, Fn 码}, 每项 2 字节; 槽数 = u16@0x88E2
KEY_TABLE = 0x8888
KEY_TABLE_COUNT_PTR = 0x88E2      # u16: 槽数 (实测 45)
GROUP_TABLE = 0x8878              # 16 字节: 扫描组(0..15) -> 键码 (顶行扫描顺序)
CONSUMER_TABLE = 0x88F4           # 32 x u16: 内部码 0xB0..0xCF -> HID Consumer usage
ACTION_SWITCH_TABLE = 0x2232      # switch8 表: 动作类型 0..9 -> 1 字节偏移(x2)
ACTION_SWITCH_BASE = 0x2232

# 由 0x217C 的 switch8 解出: 动作类型 -> (目标地址, 语义)
ACTIONS = [
    (0, 0x21BC, '默认键 (返回 1, 走默认键码)'),
    (1, 0x2416, '空操作 (返回 0)'),
    (2, 0x223C, '改键/组合: mod? 字节1=1 时按位增删 0x2000017B+1, =3 时写 0x2000017B+4'),
    (3, 0x2298, '修饰+键: 字节1=修饰位 写入 0x2000016E 并清/置, 字节2 作键码'),
    (4, 0x22DA, '消费者(多媒体): 槽 0x20000176 = {3, 字节1, 字节2} (u16 usage)'),
    (5, 0x22FE, '单字节位域: 0x20000179+1 = 字节1'),
    (6, 0x231A, '条件位域: 字节1==2 且按下时 0x20000179+1 = 字节1'),
    (7, 0x234A, '宏播放: 字节1=槽 -> *(u32*)(0x9780+槽*4+0x10), 步数/指针就绪'),
    (8, 0x23E4, '转发键位记录: 按下时 [0x200001A0]=0x90C0+槽*4, 游标 0x200001A4=1'),
    (9, 0x2416, '空操作 (同 1)'),
]

# HID Keyboard/Keypad usage (0x04..0x67) 常用名, 仅用于可读输出
HID_KB = {
    0x04: 'A', 0x05: 'B', 0x06: 'C', 0x07: 'D', 0x08: 'E', 0x09: 'F', 0x0A: 'G',
    0x0B: 'H', 0x0C: 'I', 0x0D: 'J', 0x0E: 'K', 0x0F: 'L', 0x10: 'M', 0x11: 'N',
    0x12: 'O', 0x13: 'P', 0x14: 'Q', 0x15: 'R', 0x16: 'S', 0x17: 'T', 0x18: 'U',
    0x19: 'V', 0x1A: 'W', 0x1B: 'X', 0x1C: 'Y', 0x1D: 'Z',
    0x1E: '1', 0x1F: '2', 0x20: '3', 0x21: '4', 0x22: '5', 0x23: '6', 0x24: '7',
    0x25: '8', 0x26: '9', 0x27: '0', 0x28: 'Enter', 0x29: 'Esc', 0x2A: 'Backspace',
    0x2B: 'Tab', 0x2C: 'Space', 0x2D: '-', 0x2E: '=', 0x2F: '[', 0x30: ']',
    0x31: '\\', 0x33: ';', 0x34: "'", 0x35: '`', 0x36: ',', 0x37: '.', 0x38: '/',
    0x39: 'CapsLock', 0x3A: 'F1', 0x3B: 'F2', 0x3C: 'F3', 0x3D: 'F4', 0x3E: 'F5',
    0x3F: 'F6', 0x40: 'F7', 0x41: 'F8', 0x42: 'F9', 0x43: 'F10', 0x44: 'F11',
    0x45: 'F12', 0x46: 'PrtScr', 0x47: 'ScrollLock', 0x48: 'Pause', 0x49: 'Insert',
    0x4A: 'Home', 0x4B: 'PgUp', 0x4C: 'Delete', 0x4D: 'End', 0x4E: 'PgDn',
    0x4F: 'Right', 0x50: 'Left', 0x51: 'Down', 0x52: 'Up', 0x53: 'NumLock',
    0x54: 'Num /', 0x55: 'Num *', 0x56: 'Num -', 0x57: 'Num +', 0x58: 'Num Enter',
    0x59: 'Num 1', 0x5A: 'Num 2', 0x5B: 'Num 3', 0x5C: 'Num 4', 0x5D: 'Num 5',
    0x5E: 'Num 6', 0x5F: 'Num 7', 0x60: 'Num 8', 0x61: 'Num 9', 0x62: 'Num 0',
    0x63: 'Num .', 0x64: 'NonUS\\', 0x65: 'App', 0x67: 'Num =',
}


def code_name(v):
    """把内部键码翻译成可读名 (区分修饰/消费者/普通 HID/厂商特殊)."""
    if 0xA0 <= v <= 0xA7:
        return 'MOD[%s]' % ['LCTRL', 'LSHIFT', 'LALT', 'LGUI',
                           'RCTRL', 'RSHIFT', 'RALT', 'RGUI'][v - 0xA0]
    if 0xA8 <= v <= 0xAA:
        return 'BIT[%d]' % (v - 0xA8)
    if 0xB0 <= v <= 0xCF:
        return 'CONSUMER[%d]' % (v - 0xB0)
    if v in HID_KB:
        return HID_KB[v]
    return 'VENDOR_0x%02X' % v


# 厂商特殊码 0x90..0x9F: 由主键处理函数 (0x3528 的后续 switch 链, 0x2B36..0x3100) 逐码比较
# 每项: (码, 命中地址, 语义)
VENDOR_CODES = [
    (0x90, '0x2B36', '灯效模式 = 0x11; 已为 0x11 时翻转开关 0x2000021F(置1清 0x20000210 与 0x20000486[19])'),
    (0x91, '0x2C6C', '灯效模式循环 0x08 -> 0x09 -> 0x0A'),
    (0x92, '0x2CB8', '灯效模式循环 0x0E -> 0x0F -> 0x10'),
    (0x93, '0x3028', '载入配置档 0: [0x20000186]=0 (flash 0x6400/0x6440 -> 0x20000310)'),
    (0x94, '0x304A', '载入配置档 1: [0x20000186]=1 (0x6480/0x64C0)'),
    (0x95, '0x306C', '载入配置档 2: [0x20000186]=2 (0x6500/0x6540)'),
    (0x96, '0x308E', '载入配置档 3: [0x20000186]=3 (0x6580/0x65C0)'),
    (0x97, '0x2D04', '灯效模式循环 0x05 -> 0x07 -> 0x06'),
    (0x98, '', '未实现 (镜像中无 CMP #0x98)'),
    (0x99, '', '未实现'),
    (0x9A, '', '未实现'),
    (0x9B, '', '未实现'),
    (0x9C, '0x28F2', '翻转 0x20000220 (本镜像中该标志无其它读者, 疑预留)'),
    (0x9D, '0x2734', '翻转 0x2000015C: 0x3528 @0x3630 处 0xA2<->0xA3 (LAlt<->LGUI 互换)'),
    (0x9E, '0x2762', '翻转 0x2000015D: 0x3528 @0x3656 处 0x39<->0xA0 (CapsLock<->左Ctrl 互换)'),
    (0x9F, '', '未实现'),
    (0xD0, '0x2D54', '灯效暂停/恢复: 仅 [0x200001FE]==0x13 时翻转 0x2000021F; 否则仅重渲染+存盘'),
    (0xD1, '0x2790', 'Win 键锁定: 翻转 0x20000158 (0x3528@0x355C 据此屏蔽 0xA3/0xA7/0x65)'),
    (0xD2, '0x3430', 'Fn+Space 长按恢复默认: 按下置 0x2000015B=0x1E, 主循环 0x4F0 递减归零后 BL 0x80CA'),
    (0xD3, '0x29A6', '灯效模式全量循环 [0x20000203]=(x+1)%0x11; 从 flash 0x6003/0x6004 重载亮度/速度'),
    (0xD4, '0x2FB2', '亮度 +1 (上限 5) -> BL 0x67D2 查表 0xAD12'),
    (0xD5, '0x2FF8', '亮度 -1 (下限 0)'),
    (0xD6, '0x2F6C', '动态速度 +1 (上限 5)'),
    (0xD7, '0x2EE8', '动态速度 -1 (下限 1)'),
    (0xD8, '0x2E88', '置 0x20000221=1: 灯效相位推进改走 0x20000410 的掩码/回绕算法'),
    (0xD9, '0x2EA6', '清 0x20000221=0: 相位推进回到右移算法'),
    (0xDA, '', '未实现'),
    (0xDB, '', '未实现'),
    (0xDC, '0x30B4', '直选灯效图案组 1: [0x2000021E]=1, [0x20000203]=0x11'),
    (0xDD, '0x30F6', '直选图案组 2'),
    (0xDE, '0x3138', '直选图案组 3'),
    (0xDF, '0x317A', '直选图案组 4'),
    (0xE0, '0x31BC', '直选灯效图案组 5 (与 0xDC..0xDF 合成 10 组, 见 0x74F8 表)'),
    (0xE1, '0x31FE', '直选图案组 6'),
    (0xE2, '0x3240', '直选图案组 7'),
    (0xE3, '0x3282', '直选图案组 8'),
    (0xE4, '0x32C4', '直选图案组 9'),
    (0xE5, '0x3306', '直选图案组 0'),
    (0xE6, '', '未实现 (镜像中无 CMP r0,#0xE6)'),
    (0xE7, '0x2EC4', '播放当前配置档内置序列: [0x20000156]=1, [0x20000185]=0 -> 0x3B04'),
    (0xE8, '0x2920', '[0x200001FF]==0 时翻转灯效冻结 [0x20000235]; 否则清档并 BL 0x66B2 重装载'),
    (0xE9, '0x258C', '清连发参数: [0x2000018D]=0 且 [0x2000018E]=0 (关闭 Turbo)'),
    (0xEA, '', '未实现'),
    (0xEB, '', '未实现'),
    (0xEC, '', '未实现'),
    (0xED, '', '未实现'),
    (0xEE, '', '未实现'),
    (0xEF, '', '未实现'),
    (0xF0, '', '未实现'),
    (0xF1, '0x27EC/0x3452/0x536', '仅链路模式 1 生效: 长按置 [0x2000015B]=0x1E + [0x200001C5]=3; '
                                   '倒计时归零 -> 系统键报告功能号 0x89'),
    (0xF2, '0x2818', '切换链路模式 [0x200001D8] 0<->1: 存盘(0x813E) + 0x4CC4/0x4C36 + USB 重枚举 0x9C0/0x92C'),
    (0xF3, '0x286E', '系统电源键: [0x20000180]={0x51,0x81} + [0x2000016D]=1 (Consumer 0x81 Power Down)'),
    (0xF4, '0x289A', '同上, 功能号 0x82 (System Sleep)'),
    (0xF5, '0x28C6', '同上, 功能号 0x83 (System Wake Up)'),
    (0xF6, '0x2968', '清 [0x20000235]; [0x200001FF]+1 (>=10 归 1) + BL 0x66B2 + [0x2000015E]=1 落盘'),
    (0xF7, '0x27BE', '翻转 [0x20000159] (镜像内无其它读者, 预留)'),
    (0xF8, '0x25AE', '关闭连发首次延迟: [0x2000018D]=0'),
    (0xF9, '0x25CC', '连发首次延迟 = 0xC8 (200 拍)'),
    (0xFA, '0x25EA', '连发首次延迟 = 0x32 (50 拍)'),
    (0xFB, '0x2608', '连发首次延迟 = 0x08 (8 拍)'),
    (0xFC, '0x26BC', '关闭连发周期: [0x2000018E]=0'),
    (0xFD, '0x26DA', '连发周期 = 0x08 拍'),
    (0xFE, '0x26F8', '连发周期 = 0x04 拍'),
    (0xFF, '0x2716', '连发周期 = 0x02 拍'),
]


def dump_vendor_codes():
    print('\n厂商特殊码 0x90..0x9F / 0xD0..0xFF (主键处理链):')
    prev = None
    for c, at, sem in VENDOR_CODES:
        if prev is not None and c - prev > 1:
            print('  ----')
        prev = c
        print('  0x%02X %-11s %s' % (c, ('@' + at) if at else '-', sem))


def dump_t3_tables(img):
    n = img[KEY_TABLE_COUNT_PTR] | (img[KEY_TABLE_COUNT_PTR + 1] << 8)
    print('扫描组表 0x%04X (16 项, 组 -> 键码):' % GROUP_TABLE)
    for i in range(16):
        v = img[GROUP_TABLE + i]
        print('  [%2d] 0x%02X %s' % (i, v, code_name(v)))
    print('\n默认键码表 0x%04X (槽数 %d, u16@0x%04X):' % (KEY_TABLE, n, KEY_TABLE_COUNT_PTR))
    print('  slot   正常码       Fn 码')
    for i in range(n):
        lo = img[KEY_TABLE + i * 2]
        hi = img[KEY_TABLE + i * 2 + 1]
        print('  %3d   0x%02X %-10s 0x%02X %s'
              % (i, lo, code_name(lo), hi, code_name(hi)))
    print('\n消费者码表 0x%04X (32 x u16, 内部码 0xB0+idx -> HID Consumer):' % CONSUMER_TABLE)
    for i in range(32):
        u = img[CONSUMER_TABLE + i * 2] | (img[CONSUMER_TABLE + i * 2 + 1] << 8)
        print('  0x%02X -> 0x%04X' % (0xB0 + i, u))
    print('\n动作类型分派 switch8 (表 0x%04X, 基址 0x%04X):' % (ACTION_SWITCH_TABLE, ACTION_SWITCH_BASE))
    for t in range(10):
        off = img[ACTION_SWITCH_TABLE + t]
        if t == 0:
            print('  类型 0 -> (switch 前 CMP r0,#0 已处理)  %s' % dict((a, s) for a, _, s in ACTIONS)[t])
            continue
        print('  类型 %d -> 0x%04X  %s' % (t, ACTION_SWITCH_BASE + off * 2, dict((a, s) for a, _, s in ACTIONS)[t]))
    dump_vendor_codes()


# 0x5114 (上限闸) 与 0x5104 (设置读源) / 0x5068 (flash->应答缓冲 的拷贝器) 的调用点证据
PHASE_EVIDENCE = {
    'guard': '0x5114: r2=report[8..9]; CMP r2,limit; BLE 继续, 否则清 state 返回 1 (拒绝)',
    'setSrc': '0x5104(r0=flashBase, r1=len, r2=mode): [0x200001F0]=r0, [0x200001F8]=r1, [0x200001E8]=r2',
    'reader': '0x5068: 每轮 r0=*(u32*)([0x200001F0]+i*4); report[i..i+3]=4 字节; 校验和累加; i 到 0x40 换块',
    'base': '0x9080/0x90C0/0x9000/0x9340/0x97C0 均为 flash 地址 (0x4FD4 处直接与 0x9080 比较可证)',
}


def find_literal_refs(img, value):
    """找出所有 'LDR Rt,[PC,#imm8*4]' 且文字池值 == value 的指令地址."""
    pool = {}
    for a in range(CODE_LO, CODE_HI - 3, 4):
        if struct_u32(img, a) == value:
            pool.setdefault(a, []).append(a)
    hits = []
    for a in range(CODE_LO, CODE_HI - 1, 2):
        w = u16(img, a)
        if (w & 0xF800) != 0x4800:
            continue
        base = (a + 4) & ~3
        tgt = base + (w & 0xFF) * 4
        if tgt in pool:
            hits.append((a, tgt))
    return hits


def struct_u32(img, a):
    return img[a] | (img[a + 1] << 8) | (img[a + 2] << 16) | (img[a + 3] << 24)


def verify_dispatch(img):
    """逐条自校: CMP 位置必须真是指令 CMP r4,#cmd, 否则说明解错了分支."""
    rows, bad = [], 0
    for cmd, cmp_addr, handler in DISPATCH:
        w = u16(img, cmp_addr)
        ok = (w == 0x2C00 | cmd)
        bad += 0 if ok else 1
        rows.append({
            'cmd': '%02X' % cmd,
            'cmpAddr': '0x%X' % cmp_addr,
            'cmpWord': '0x%04X' % w,
            'handlerAddr': '0x%X' % handler,
            'verified': ok,
        })
    return rows, bad


def cluster(hits):
    """把命令码命中的 CMP #imm8 按 64B 窗口聚合."""
    marks = [(a, imm) for a, rn, imm in hits if imm in CMDS]
    groups = []
    for a, imm in marks:
        if groups and a - groups[-1][0] <= WINDOW:
            groups[-1][1].append((a, imm))
            groups[-1][0] = a
        else:
            groups.append([a, [(a, imm)]])
    return [(g[0] - WINDOW, g[0], g[1]) for g in groups]


def annotate(img, a):
    """ARMv6-M Thumb-1 16-bit 解码 (覆盖全部分支/访存/数据处理格式) + BL."""
    w = u16(img, a)
    r = lambda x: 'r%d' % x
    if (w & 0xF800) == 0x0000:
        return 'LSLS %s,%s,#%d' % (r(w & 7), r((w >> 3) & 7), (w >> 6) & 0x1F)
    if (w & 0xF800) == 0x0800:
        return 'LSRS %s,%s,#%d' % (r(w & 7), r((w >> 3) & 7), (w >> 6) & 0x1F)
    if (w & 0xF800) == 0x1000:
        return 'ASRS %s,%s,#%d' % (r(w & 7), r((w >> 3) & 7), (w >> 6) & 0x1F)
    if (w & 0xFE00) in (0x1800, 0x1A00):
        op = 'ADDS' if (w & 0xFE00) == 0x1800 else 'SUBS'
        return '%s %s,%s,%s' % (op, r(w & 7), r((w >> 3) & 7), r((w >> 6) & 7))
    if (w & 0xFE00) in (0x1C00, 0x1E00):
        op = 'ADDS' if (w & 0xFE00) == 0x1C00 else 'SUBS'
        return '%s %s,%s,#%d' % (op, r(w & 7), r((w >> 3) & 7), (w >> 6) & 7)
    if (w & 0xE000) == 0x2000:
        op = ['MOVS', 'CMP', 'ADDS', 'SUBS'][(w >> 11) & 3]
        return '%s %s,#0x%02X' % (op, r((w >> 8) & 7), w & 0xFF)
    if (w & 0xFC00) == 0x4000:
        op = ['ANDS', 'EORS', 'LSLS', 'LSRS', 'ASRS', 'ADCS', 'SBCS', 'RORS',
              'TST', 'RSBS', 'CMP', 'CMN', 'ORRS', 'MULS', 'BICS', 'MVNS'][(w >> 6) & 0xF]
        return '%s %s,%s' % (op, r(w & 7), r((w >> 3) & 7))
    if (w & 0xFC00) == 0x4400:
        op = (w >> 8) & 3
        rd = (w & 7) | ((w >> 4) & 8)
        rm = (w >> 3) & 0xF
        if op == 3:
            return 'BLX/BX %s' % r(rm)
        return '%s %s,%s' % (['ADD', 'CMP', 'MOV'][op], r(rd), r(rm))
    if (w & 0xF800) == 0x4800:
        base = (a + 4) & ~3
        tgt = base + (w & 0xFF) * 4
        return 'LDR r%d,[pc,#%d] -> [0x%X] = 0x%08X' % (
            (w >> 8) & 7, (w & 0xFF) * 4, tgt, struct_u32(img, tgt))
    if (w & 0xFE00) in (0x5000, 0x5200, 0x5400, 0x5600, 0x5800, 0x5A00, 0x5C00, 0x5E00):
        op = {0x5000: 'STR', 0x5200: 'STRH', 0x5400: 'STRB', 0x5600: 'LDRSB',
              0x5800: 'LDR', 0x5A00: 'LDRH', 0x5C00: 'LDRB', 0x5E00: 'LDRSH'}[w & 0xFE00]
        return '%s %s,[%s,%s]' % (op, r(w & 7), r((w >> 3) & 7), r((w >> 6) & 7))
    if (w & 0xF800) in (0x6000, 0x6800, 0x7000, 0x7800, 0x8000, 0x8800):
        op = {0x6000: 'STR', 0x6800: 'LDR', 0x7000: 'STRB',
              0x7800: 'LDRB', 0x8000: 'STRH', 0x8800: 'LDRH'}[w & 0xF800]
        return '%s %s,[%s,#0x%X]' % (op, r(w & 7), r((w >> 3) & 7), (w >> 6) & 0x1F)
    if (w & 0xF000) in (0x9000, 0x9800):
        return '%s %s,[sp,#0x%X]' % ('STR' if (w & 0xF000) == 0x9000 else 'LDR',
                                     r((w >> 8) & 7), (w & 0xFF) * 4)
    if (w & 0xF000) == 0xA000:
        if w & 0x0800:
            return 'ADD %s,sp,#0x%X' % (r((w >> 8) & 7), (w & 0xFF) * 4)
        return 'ADR %s,0x%X' % (r((w >> 8) & 7), ((a + 4) & ~3) + (w & 0xFF) * 4)
    if (w & 0xFF00) == 0xB000:
        return '%s sp,#0x%X' % ('SUB' if w & 0x80 else 'ADD', (w & 0x7F) * 4)
    if (w & 0xFE00) == 0xB400:
        ls = [r(i) for i in range(8) if w & (1 << i)]
        if w & 0x100:
            ls.append('lr')
        return 'PUSH {%s}' % ','.join(ls)
    if (w & 0xFE00) == 0xBC00:
        ls = [r(i) for i in range(8) if w & (1 << i)]
        if w & 0x100:
            ls.append('pc')
        return 'POP {%s}' % ','.join(ls)
    if (w & 0xFF00) == 0xB200:
        op = {0xB200: 'SXTH', 0xB240: 'SXTB', 0xB280: 'UXTH', 0xB2C0: 'UXTB',
              0xBA00: 'REV', 0xBA40: 'REV16', 0xBAC0: 'REVSH'}.get(w & 0xFFC0)
        return '%s %s,%s' % (op, r(w & 7), r((w >> 3) & 7)) if op else ''
    if (w & 0xF500) == 0xB100:
        i = (w >> 3) & 0x1F
        off = (i | (0x20 if w & 0x20 else 0))
        off = off - 0x40 if w & 0x20 else off
        return '%s %s,0x%X' % ('CBNZ' if w & 0x800 else 'CBZ', r(w & 7), (a + 4 + off * 2) & 0xFFFFFFFF)
    if (w & 0xFF00) == 0xBE00:
        return 'BKPT #0x%02X' % (w & 0xFF)
    if (w & 0xFF00) == 0xBF00:
        return 'NOP/IT'
    if (w & 0xF000) in (0xC000, 0xC800):
        return '%s %s!,{%s}' % ('STMIA' if (w & 0xF000) == 0xC000 else 'LDMIA',
                                r((w >> 8) & 7), ','.join(r(i) for i in range(8) if w & (1 << i)))
    if (w & 0xF000) == 0xD000:
        cond = ['EQ', 'NE', 'CS', 'CC', 'MI', 'PL', 'VS', 'VC', 'HI', 'LS', 'GE', 'LT', 'GT', 'LE', 'AL', 'XX'][(w >> 8) & 0xF]
        imm = w & 0xFF
        if imm > 0x7F:
            imm -= 0x100
        return 'B%s 0x%X' % (cond, (a + 4 + imm * 2) & 0xFFFFFFFF)
    if (w & 0xFF00) == 0xDF00:
        return 'SVC #0x%02X' % (w & 0xFF)
    if (w & 0xF800) == 0xE000:
        imm = w & 0x7FF
        if imm > 0x3FF:
            imm -= 0x800
        return 'B 0x%X' % ((a + 4 + imm * 2) & 0xFFFFFFFF)
    if (w & 0xF800) == 0xF000:
        t = decode_bl(img, a)
        return 'BL 0x%X' % t if t is not None else 'BL?'
    return 'UNDEF 0x%04X' % w


def dump(img, lo, hi):
    a = lo
    while a < hi:
        w = u16(img, a)
        if (w & 0xF800) == 0xF000 and decode_bl(img, a) is not None:
            print('0x%04X: %02X %02X %02X %02X   %-22s' % (a, img[a], img[a + 1], img[a + 2], img[a + 3],
                                                          annotate(img, a)))
            a += 4
        else:
            print('0x%04X: %02X %02X         %-22s' % (a, img[a], img[a + 1], annotate(img, a)))
            a += 2


def main():
    img = open(BIN, 'rb').read()
    if len(sys.argv) >= 3 and sys.argv[1] == 'clusters':
        vals = {int(x, 0) for x in sys.argv[2].split(',')}
        hits = [(a, rn, im) for a, rn, im in scan_cmp_imm(img) if im in vals]
        best = []
        for reg in range(8):
            g = [(a, imm) for a, rn, imm in hits if rn == reg]
            for i in range(len(g)):
                win = [(a, im) for a, im in g[i:] if a - g[i][0] <= 96]
                kinds = {im for _, im in win}
                if len(kinds) >= 3:
                    best.append((len(kinds), reg, g[i][0], win))
        best.sort(reverse=True)
        seen = set()
        print('同寄存器多样立即数簇 (窗口 96B, 覆盖 >=3 种):')
        for n, reg, start, win in best[:12]:
            key = (reg, start)
            if key in seen:
                continue
            seen.add(key)
            print('  r%d @0x%04X..0x%04X  %d 种: %s' % (
                reg, start, win[-1][0], n,
                ' '.join('%02X@0x%X' % (im, a) for a, im in win)))
        return 0
    if len(sys.argv) >= 3 and sys.argv[1] == 'xref':
        val = int(sys.argv[2], 0)
        print('literal-ref sites for 0x%08X:' % val)
        for a, p in find_literal_refs(img, val):
            ctx = ' | '.join(annotate(img, x) for x in range(max(0, a - 6), a + 8, 2))
            print('  @0x%X  ...%s' % (a, ctx))
        calls = scan_calls(img)
        print('BL callers of 0x%X: %s' % (val, ', '.join('0x%X' % c for c in calls.get(val, [])) or 'none'))
        return 0
    if len(sys.argv) >= 4 and sys.argv[1] == 'dump':
        dump(img, int(sys.argv[2], 0), int(sys.argv[3], 0))
        return 0
    if len(sys.argv) >= 2 and sys.argv[1] == 'keys':
        dump_t3_tables(img)
        return 0
    imm_hits = scan_cmp_imm(img)
    reg_hits = scan_cmp_reg(img)
    jt = scan_jump_table_bootstrap(img)

    print('sha256 = ' + hashlib.sha256(img).hexdigest())
    print('CMP #imm8 总数 = %d ; CMP Rn,Rm = %d ; TBB/TBH 引导候选 = %d'
          % (len(imm_hits), len(reg_hits), len(jt)))
    print('\n单个命令码的 CMP 命中 (每种最多列 12 处):')
    for cmd, desc in sorted(CMDS.items()):
        got = [(a, rn) for a, rn, imm in imm_hits if imm == cmd]
        print('  %02X %-22s n=%-3d %s' % (cmd, desc, len(got),
              ', '.join('0x%X(r%d)' % (a, rn) for a, rn in got[:12])))

    groups = cluster(imm_hits)
    cands = [g for g in groups if len({i for _, i in g[2]}) >= MIN_KINDS]
    print('\n候选分发链窗口 (窗口内不同命令码 >= %d):' % MIN_KINDS)
    for lo, hi, items in cands:
        kinds = sorted({i for _, i in items})
        print('  0x%04X..0x%04X  种类=%2d  %s' % (lo, hi, len(kinds),
              ' '.join('%02X@0x%X' % (i, a) for a, i in items)))

    # --- 调用关系: 谁调用了候选分发器 ---
    calls = scan_calls(img)
    print('\n候选分发器 (0x513E) 的调用点:')
    for c in calls.get(0x513E, []):
        print('  BL @0x%04X' % c)
    print('候选分发器同族函数 (0x513E 前后 0x40 内) 的调用点:')
    for t in sorted(calls):
        if 0x50E0 <= t < 0x5260:
            print('  0x%04X <- %s' % (t, ', '.join('0x%X' % x for x in calls[t])))

    # --- 分发表自校 ---
    rows, bad = verify_dispatch(img)
    print('\n手工解出的分发表自校 (%d 条):' % len(rows))
    for r in rows:
        print('  %s  CMP@%s=%s  handler=%s  %s'
              % (r['cmd'], r['cmpAddr'], r['cmpWord'], r['handlerAddr'],
                 'OK' if r['verified'] else 'MISMATCH'))
    print('自校结果: ' + ('全部一致' if not bad else '%d 条不一致' % bad))
    print('\nhandler 固定目标常量: ' + ', '.join(
        '%02X->0x%X' % (c, a) for c, a in sorted(HANDLER_TARGET.items())))

    # --- handler 内的 BL 目标 (F0/AB 等) ---
    print('\nhandler 区 (0x513E..0x5228) 内的 BL:')
    for t in sorted(calls):
        for c in calls[t]:
            if 0x513E <= c < 0x5228:
                print('  0x%X -> 0x%X' % (c, t))

    # --- 报文缓冲 (0x200002AC 及其 +1) 的引用点 ---
    print('\n引用报文缓冲 0x200002AC 的 LDR 指令:')
    for a, p in find_literal_refs(img, 0x200002AC):
        print('  @0x%X  (pool 0x%X)' % (a, p))
    print('\n引用 0x200002AD (命令字) 的 LDR 指令:')
    for a, p in find_literal_refs(img, 0x200002AD):
        print('  @0x%X  (pool 0x%X)' % (a, p))

    # --- 状态机 0x547C 的调用点 ---
    print('\n会话状态机 0x547C 调用点: ' + ', '.join('0x%X' % c for c in calls.get(0x547C, [])))

    payload = {
        'firmwareSha256': hashlib.sha256(img).hexdigest(),
        'scan': {
            'codeRange': ['0x%04X' % CODE_LO, '0x%04X' % CODE_HI],
            'window': WINDOW,
            'minKinds': MIN_KINDS,
            'cmpImmTotal': len(imm_hits),
            'cmpRegTotal': len(reg_hits),
            'jumpTableBootstrap': ['0x%X' % a for a in jt],
            'perCommand': {('%02X' % c): {
                'desc': d,
                'cmpImmHits': [[hex(a), rn] for a, rn, imm in imm_hits if imm == c],
            } for c, d in CMDS.items()},
            'candidateWindows': [{
                'start': '0x%04X' % lo, 'end': '0x%04X' % hi,
                'hits': [{'addr': hex(a), 'cmd': '%02X' % i} for a, i in items],
            } for lo, hi, items in cands],
            'callGraph': {
                'dispatcher': '0x513E',
                'callers': ['0x%X' % c for c in calls.get(0x513E, [])],
                'receiver': '0x5228',
                'receiverCallers': ['0x%X' % c for c in calls.get(0x5228, [])],
            },
        },
        'findings': {
            'receiver': {
                'func': '0x5228',
                'reportBuf': '0x200002AC',
                'channelByte': 'report[0] == 0x04 (CMP r6,#4 @0x526E)',
                'cmdByte': 'report[1] = [0x200002AD] -> r5',
                'lenField': '16-bit @0x200002B4 (= report[8..9]) -> r4',
                'pendingFlag': '0x20000130 bit0',
                'errorPath': '0x52D4 写入 0xFF 到 [x+0x17]',
                'confidence': '代码实证',
            },
            'dispatcher': {
                'func': '0x513E',
                'shape': '编译器生成的二分查找 switch (BGT/DC + BEQ/D0 树)',
                'acceptedCommands': ['%02X' % c for c, _, _ in DISPATCH],
                'default': '0x5224 MOVS r0,#0 (拒绝)',
                'table': rows,
                'confidence': '代码实证',
            },
            'secondPhase': {
                'switchAddr': '0x530E',
                'switchRegister': 'r5 (同一命令字)',
                'note': '待第一相位 pending 位为 0 时进入, 逐命令处理数据块阶段',
                'confidence': '代码实证(结构) / 静态推断(语义)',
            },
            'supportsHostOffsetRead': False,
            'readback': {
                'verdict': True,
                'how': ('第二相位 (0x530E) 为每个段提供成对命令: 偶数/奇数中的读命令把'
                        '固定 flash 基址 + 主机块数交给 0x5104, 由 0x5068 把该段内容拷进应答缓冲 0x200002AC'),
                'readCommands': {('0x%02X' % c): {
                    'flashBase': '0x%X' % b, 'lenExpr': ln, 'mode': m,
                } for c, _, b, ln, m, _ in SECOND_PHASE if m == 1},
                'writeCommands': {('0x%02X' % c): {
                    'flashBase': '0x%X' % b, 'lenExpr': ln, 'mode': m,
                } for c, _, b, ln, m, _ in SECOND_PHASE if m == 2},
                'limits': {('0x%02X' % c): '0x%X' % lim for c, lim, _, _, _, _ in SECOND_PHASE},
                'hostOffsetControl': 'none (基址固定, 主机只能给块数)',
                'confidence': '代码实证 (结构) / 静态推断 (长度单位与模式语义)',
                'note': '此前"无回读"结论被推翻: 旧结论只看第一相位写路径, 漏了第二相位的成对读命令',
            },
            'macroCapacitySignal': {
                'flashBase': '0x97C0',
                'readLimitBlocks': '0x30', 'writeLimitBlocks': '0x31',
                'note': '宏区上限远高于当前工具自限的 17 块, 待实机复验后再放开',
                'confidence': '代码实证 (常量) / 静态推断 (单位)',
            },
            'phaseEvidence': PHASE_EVIDENCE,
            'stateMachine': {
                'func': '0x547C',
                'switchOn': 'state byte [0x200001E8]',
                'table': '0x5488 bytes 05 04 07 0A 0D 10 13 00 -> 8 cases',
                'cases': {
                    '0': '0x5228  命令接收 (report[0]==4 -> 分发器 0x513E)',
                    '1': '0x5068  读: flash -> 应答缓冲 0x200002AC',
                    '2': '0x4F92  写: 只有 BL 0x5956 (program words)',
                    '3': '0x4EB0  构造 04 02 状态应答',
                    '4': '0x4E84  清 pending 位并记录结果',
                },
                'confidence': '代码实证',
            },
            'eraseCallers': {
                'eraseFunc': '0x58B0 (cmd 2 + addr + trigger, poll busy)',
                'directBlCallers': [],
                'literalPointers': [],
                'writePath': '0x4F92 -> 0x5956 only (program), 无擦除调用',
                'verdict': '应用代码中未找到擦除调用: 要么控制器 program 前隐式擦页(硬件行为), 要么擦除发生在未定位路径',
                'confidence': '代码实证(未找到) / 静态推断(隐式擦页可能性)',
            },
            'flashPrimitives': {
                'controller': '0x40062000',
                'regs': {
                    '+0x04': 'status: bit0=busy, bit2=fail',
                    '+0x08': 'command: 1=program word, 2=erase; bit6(0x40)=trigger',
                    '+0x0C': 'data word',
                    '+0x10': 'target address',
                },
                'programByte': '0x58D4(addr, byteLen, src) -> 0 = ok; copies 4B at a time',
                'programWord': '0x5956(addr, wordCount, src) -> same, counted in words',
                'wrapper': '0x1D16(addr, src, len): copy to RAM staging 0x20000C7A -> 0x58D4; result 1 => infinite loop (halt)',
                'erase': 'inside 0x58B0 block: command 2 + address; caller not yet located',
                'confidence': '代码实证',
            },
            'f0Semantics': {
                'target': 'flash 0x6200, 8 bytes',
                'payload': '{0xA5, 7 status bytes read from RAM}',
                'imageDefaultAt0x6200': 'A5 00 01 04 04 01 00 FF ...',
                'verdict': '04 f0 写的是 flash 0x6200 上的 8 字节状态记录, 不是键位段也不直接是宏段',
                'confidence': '代码实证 (目标与内容) / 静态推断 (是否影响持久化)',
            },
            'matrixBuffers': {
                'addr': ['0x2000078E', '0x2000088A', '0x20000986'],
                'entries': 0x7E,
                'note': '三块 126 x u16 缓冲, 间距 0xFC; 疑似扫描矩阵/报告状态, 与 144 格寻址空间不同',
                'confidence': '静态推断',
            },
            'cmd05': '0x5198 仅 MOVS r0,#1 后返回, 无任何副作用 => 04 05 是空操作 (代码实证)',
            't3': {
                'defaultKeyTable': {
                    'addr': '0x%X' % KEY_TABLE,
                    'entryBytes': 2,
                    'count': img[KEY_TABLE_COUNT_PTR] | (img[KEY_TABLE_COUNT_PTR + 1] << 8),
                    'layout': 'b0 = 正常码 (HID usage 或 0xA0..0xCF 内部码), b1 = Fn 码',
                    'readers': ['0x3482 反向查槽 (低字节 == [0x2000013E])',
                                '0x34C4/0x350A 正向取码 (槽 -> b1 -> [0x2000013E])'],
                    'runtime': {
                        'scanBitmap': '0x20000149 (18B, 144 bit, 0x8934 为位掩码表)',
                        'currentCode': '0x2000013E',
                        'pressFlag': '0x20000152',
                        'boundCheck': 'u16@0x88E2 = %d' % (img[KEY_TABLE_COUNT_PTR] | (img[KEY_TABLE_COUNT_PTR + 1] << 8)),
                    },
                    'verdict': '默认键码是静态表 (按扫描槽排列), 但值域是厂商内部码而非纯 HID; '
                               'T4 的"无静态默认表"结论需更正为"无 144 格线性 HID 表"',
                    'confidence': '代码实证',
                },
                'groupTable': {
                    'addr': '0x%X' % GROUP_TABLE,
                    'count': 16,
                    'note': '顶行扫描顺序: Esc/F4/F8/F12/F1/F5/F9/PrtScr/F3/F7/F11/Pause/F2/F6/F10/ScrollLock',
                    'confidence': '代码实证',
                },
                'consumerMap': {
                    'addr': '0x%X' % CONSUMER_TABLE,
                    'count': 32,
                    'mapping': '内部码 0xB0..0xCF -> HID Consumer usage (u16)',
                    'user': '0x1DEE @0x1E62: (code-0xB0)*2 -> LDRH 表项 -> 槽 0x20000176 = {3, lo, hi}',
                    'confidence': '代码实证',
                },
                'actionSwitch': {
                    'func': '0x217C',
                    'switchOn': '动作记录 byte0 (记录来自 0x9090 段, 经 0x8728 表索引)',
                    'helper': '0x5FC0 = __ARM_common_switch8 (无界变体, 表前 1 字节 0xFE 使比较恒真)',
                    'tableAddr': '0x%X' % ACTION_SWITCH_TABLE,
                    'cases': [{'type': t, 'target': '0x%X' % tg, 'semantic': s} for t, tg, s in ACTIONS],
                    'wireFormat': {
                        '0x00': '默认 (无覆盖)',
                        '0x01': '鼠标: b1=01 按键(02=b2 位) / b1=03 滚轮(b2=delta)',
                        '0x02': '改键: b1=修饰位, b2=HID usage',
                        '0x03': '多媒体: b1..b2 = Consumer usage (LE)',
                        '0x06': '宏: b1=槽, b2=mode(0/1/2), b3=循环次数',
                        '0x07': '连击: b1..b3 = 1..3 个 HID usage',
                    },
                    'wireFormatSource': 'app/main/protocol.js buildKeymap (抓包实测锚) 与固件 0x217C 分支交叉核对',
                    'confidence': '代码实证 (0x217C 分支) / 实测 (线格式)',
                },
                'vendorCodes': {
                    'handler': '主键处理链 (0x2B36..0x3100 为主; 0xD2 另有 0x3430 按下标志 + 0x4F0 主循环计时)',
                    'codes': [{'code': '0x%02X' % c, 'at': at, 'semantic': sem} for c, at, sem in VENDOR_CODES],
                    'notes': {
                        'lightModeId': '[0x20000203]; 0x7BAC 按它 switch8 应用灯效, 0x813E 落盘 flash 0x6200',
                        'lightApply': '0x7BAC: 清 0x2000021F, >0x11 时从 0x6201 取实际 id, 表 0x7BD0 分派到 0x79A0..0x7B14 各效果',
                        'profileLoad': '0x241E: 档号 [0x20000186] 0..3 -> 从 flash 0x6400+档*0x80 各拷 2x64B 到 0x20000310',
                        'unusedFlag9C': '[0x20000220] 仅 0x2904/0x290E/0x2916 三处自读写, 无其它读者 (不是 Win 锁定)',
                        'swapAltWin': '[0x2000015C] 在 0x3630 把 0xA2<->0xA3 互换后再送 0x1DEE',
                        'swapCapsCtrl': '[0x2000015D] 在 0x3656 把 0x39<->0xA0 互换后再送 0x1DEE',
                        'winLock': '[0x20000158] 在 0x355C 屏蔽 0xA3(LGUI)/0xA7(RGUI)/0x65(App)',
                        'brightness': '[0x20000219] 档 0..5; 0x67D2 用 0xAD12 表换算实际值',
                        'speed': '[0x2000021B] 档 1..5; [0x2000021D] 为"已改需重绘"',
                        'phaseFlag': '[0x20000221]: 0=右移推进 (0x6F50), 1=掩码/回绕推进 (0x6F30)',
                        'resetDefaults': '0x80CA: 清 0x20000206/0x20000205/0x20000233, [0x200001FE]=0x14, [0x2000020A]=0x76C',
                        'lightSubMode': '[0x200001FE]: 0x13 时 0xD0/0xDC..0xDF 才生效; 复位后置 0x14',
                        'limitHint': '0x81D4: 亮度/速度到极限时置 0x2000020F=1 并清动画计时; 0x81F2 置 0x2000021F=1',
                        'fnKey': '0xAF = Fn 键本身 (0x3600 置 [0x2000013A]=1 与 [0x20000151])',
                        'turbo': '连发: 0xF8..0xFB 写 [0x2000018D]=首次延迟(0/0xC8/0x32/0x08), '
                                 '0xFC..0xFF 写 [0x2000018E]=周期(0/0x08/0x04/0x02), 0xE9 同时清两者; '
                                 '按下普通键时 0x1DEE@0x1EEC 把 [0x18D] 拷进倒计时 [0x2000018F] 并存键码 [0x2000013F]; '
                                 '0x450@0x678 每 [0x20000004] 快拍递减, 归零后翻转按下/松开 [0x20000152] 并重装 [0x18E] + BL 0x3F8A 补发',
                        'systemReport': '[0x20000180] 是 4B 系统键报告缓冲: 0xF3/F4/F5 与 0xF1 长按写 {0x51, 功能号} + [0x2000016D]=1; '
                                        '0x430@主循环把 [0] 改 5 后 0x768(端点2, 4B) 发送, 返回 0 才清 [0x2000016D]; '
                                        '0x768(ep,ptr,len) = USB 端点写 (1=6KRO 8B, 2=NKRO/系统, 返回 2=忙 4=参数错 5=缓冲不足)',
                        'linkMode': '[0x200001D8] 链路模式 0/1, 持久化在 flash 0x6200 记录第 5 字节, 上电由 0x65C 回读; '
                                    '0xF2 翻转并 0x813E 存盘 + 0x4CC4/0x4C36 重下发 + 0x9C0/0x92C USB 重枚举; '
                                    '主循环 0x4D4 在 [0x200001DE] 倒计时归零时按模式重发配置; 0x690 按模式选 0x314/0x158',
                        'saveDirty': '[0x2000015E] = "状态已改动待落盘"; 0x3624 检测后清零并 BL 0x813E 写 flash 0x6200; '
                                     '0xD4..0xD7 (亮度/速度) 与 0xE8/0xF6 都会置位',
                        'lightFreeze': '[0x20000235] 非 0 时 0x7E68 直接返回 (跳过灯效分档与 0x20000BFC 逐字节衰减)',
                        'lightZoneTier': '0x66B2: switch([0x200001FF]) 装载 3 组 x 4 字节分区掩码 0x2000023F/243/247 (0x00/0xFF 组合); '
                                         '0x7E68 再拷到 0x2000024B/24F/253; [0x200001FF] 由 0xF6 在 1..10 循环, 上电由 0x6866 从 flash 0x6206 回读',
                        'stateRecord6200': '0x813E 打包 {A5, [0x203]灯效id, [0x21E]图案组, [0x219]亮度, [0x21B]速度, [0x1D8]链路模式, [0x1FF]档号} 8B 写 flash 0x6200',
                        'slowTick': '[0x2000015B] 长按倒计时 (0x1E=30) 与 [0x2000018F] 连发倒计时同源: 慢拍 = 0x4EE 的 [0x200001D9] 计满 0x32; '
                                    '手册"长按 3 秒" => 慢拍 ~100ms; 快拍 = [0x20000004] (0x6B0 周期任务计满 2)',
                        'noReaderFlags': '[0x20000220] (0x9C) 与 [0x20000159] (0xF7) 在镜像内只有自读写, 无消费者',
                    },
                    'notImplemented': ['0x98', '0x99', '0x9A', '0x9B', '0x9F', '0xDA', '0xDB',
                                       '0xE6', '0xEA', '0xEB', '0xEC', '0xED', '0xEE', '0xEF', '0xF0'],
                    'manualMap': {
                        'Fn+Win': '0xD1 Win 锁定',
                        'Fn+Space(长按)': '0xD2 恢复默认',
                        'Fn+↑ / Fn+↓': '0xD4 / 0xD5 亮度+/-',
                        'Fn+→ / Fn+←': '0xD6 / 0xD7 速度+/-',
                        'Fn+PgDn': '0xD3 灯效模式全量循环',
                        'Fn+PrtScr': '0xD0 灯效暂停/恢复',
                        'Fn+Alt': '0x9D Alt/Win 互换',
                        'Fn+CapsLock': '0x9E Caps/Ctrl 互换',
                        'Fn+Tab': '0xF2 链路模式切换 (存盘 + USB 重枚举); 手册称"默认/驱动加载模式切换"',
                        'Fn+Esc': '0xE9 关闭连发 (清 [0x18D]/[0x18E]); 0xF1 长按发系统功能号 0x89',
                        'Fn+F1..F4': '0xF8..0xFB 连发首次延迟 off/200/50/8',
                        'Fn+F5..F8': '0xFC..0xFF 连发周期 off/8/4/2',
                        '手册 Fn+F1..F7 = 媒体键': '与固件不符: 0xF8..0xFF 实为连发参数, 不产出 Consumer usage',
                    },
                    'confidence': '代码实证 (分支与写入目标) / 实测+手册 (功能命名)',
                },
            },
        },
    }
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    print('\n已写出 ' + os.path.relpath(OUT, ROOT))
    return 0


if __name__ == '__main__':
    sys.exit(main())
