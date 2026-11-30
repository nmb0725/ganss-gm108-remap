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


def main():
    img = open(BIN, 'rb').read()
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
            'readbackReason': ('全部分支只使用固定目标常量 (0x930F/0x97BC/0xA3FC/0x90BC); '
                               '报文里唯一的可变数值是 [8..9] 块数, 没有任何由主机指定地址/偏移的字段'),
            'readbackResidualRisk': [
                'GET_REPORT (EP0 IN) 路径尚未定位: 观测到的”回显上次 SET”与”应答缓冲即收报缓冲”一致 (静态推断)',
                'F0/F1/F2/F3 与 0xE0 四个未公开命令的 BL 目标尚未展开',
            ],
            'cmd05': '0x5198 仅 MOVS r0,#1 后返回, 无任何副作用 => 04 05 是空操作 (代码实证)',
        },
    }
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    print('\n已写出 ' + os.path.relpath(OUT, ROOT))
    return 0


if __name__ == '__main__':
    sys.exit(main())
