export const DESIGN_W = 1000;
export const DESIGN_H = 600;
export const ATLAS = 1536;

export type Rect = [number, number, number, number];

export const QTILE: Rect[] = [
    [0, 0, 256, 256],
    [0, 256, 256, 256],
    [0, 512, 256, 256],
    [0, 768, 256, 256],
    [0, 1024, 256, 256],
    [0, 1280, 256, 256],
];

export const Q: Record<string, Rect> = {
    path: [256, 384, 64, 32],
    start: [256, 0, 128, 256],
    finish: [384, 0, 128, 256],
    unknown: [512, 0, 128, 256],
    moveB: [256, 256, 64, 64],
    moveF: [256, 320, 64, 64],
    warn: [320, 256, 64, 64],
    question: [320, 320, 64, 64],
    hospital: [384, 256, 128, 128],
    jail: [384, 384, 128, 128],
    target: [256, 512, 256, 256],
};

export const UIQ: Record<string, Rect> = {
    exit: [0, 0, 128, 128],
    skin: [0, 128, 128, 128],
    doodle: [0, 256, 128, 128],
    gacha: [0, 384, 128, 128],
    settings: [0, 512, 128, 128],
    subscribe: [0, 640, 128, 128],
};

export const C: Record<string, string> = {
    D: '#101010',
    DD: '#000000',
    dD: '#060606',
    lD: '#3C3C3C',
    LD: '#7A7A7A',
    DL: '#B8B8B8',
    dL: '#DBDBDB',
    L: '#FDFDFD',
    W: '#FFFFFF',
    LB: '#B2B8F4',
    LM: '#DEA9D1',
    lG: '#69D37A',
    lS: '#B0CCEB',
    S: '#007BFF',
    LS: '#B0CCEB',
    R: '#FF3126',
    LR: '#FFC0BC',
};

export const LANG = {
    menu_title: '仍然不知道叫啥棋',
    menu_info: '26F工作室 & 略nd  联合出品\n开发火热进行中(确信)，目前功能极少，仅供演示',
    menu_offline: '一个人玩',
    menu_lan: '局域网玩',
    menu_create: '创建房间',
    menu_join: '加入房间',
    menu_back: '返回',
    menu_map_title: '选择地图',
    menu_map_default: '默认地图',
    menu_map_random: '自动生成',
    menu_map_random_short: '自动生成(短)',
    menu_map_random_medium: '自动生成(中)',
    menu_map_random_long: '自动生成(长)',
    toast_random: '自动生成地图\n小心连锁惩罚!',
    toast_seed: '种子: %d',
    menu_subTitle: { lan: '局域网游戏' },
    leave_sure: '返回主菜单',
    quit_title_quit: '退出?',
    quit_title_back: '离开?',
    quit_back: '按错了 返回',
    quit_sure: '嗯 我要离开',
    play_choosePlayer: '选择一个玩家',
    play_teleport: '传送!',
    play_stop: '停止!',
    play_reverse: '反转!',
    play_exit: '被救出!',
    play_extraTurn: '额外回合!',
    play_skipTurn: '跳过回合!',
    play_noTarget: '没有目标!',
    prop_step: '+%d步',
    prop_move_f: '%s进%d格',
    prop_move_b: '%s退%d格',
    prop_stop: '停止',
    prop_reverse: '反转',
    prop_diceMod: '下次点数%s%s',
    prop_exTurn_extra: '额外%d回合',
    prop_exTurn_skip: '跳过%d回合',
    prop_swap: '指定别人换位',
    prop_exit: '救人出狱',
    log_dice: '丢出了%d点',
    toast_demo: '略nd地图一号\n鼠标左键走路右键掷骰',
    toast_unavailable: '暂不可用',
} as const;

export const REF_NAME: Record<string, string> = {
    '@self': '',
    '@spec': '指定玩家',
    '@spec_ex': '指定其他玩家',
    '@spec_free': '指定自由玩家',
    '@spec_free_ex': '指定其他自由玩家',
    '@spec_trap_jail': '指定坐牢玩家',
    '@spec_trap_jail_ex': '指定其他坐牢玩家',
    '@spec_trap_hosp': '指定住院玩家',
    '@spec_trap_hosp_ex': '指定其他住院玩家',
    '@random': '随机玩家',
    '@random_ex': '随机其他玩家',
    '@nearest': '最近玩家',
    '@farthest': '最远玩家',
    '@front': '前方玩家',
    '@behind': '后方玩家',
    '@next': '下一个玩家',
    '@prev': '上一个玩家',
    '@first': '第一名',
    '@last': '最后一名',
};

export interface Shade {
    shadeX: number;
    shadeY: number;
    shadeR: number;
}
export const DEFAULT_SHADE: Shade = { shadeX: 0.013, shadeY: 0.1, shadeR: 0.2 };
export const SHADE: Record<string, Shade> = {
    '一只略': { shadeX: -0.005, shadeY: 0.1, shadeR: 0.2 },
    '关注娘': { shadeX: 0.013, shadeY: 0.1, shadeR: 0.2 },
};

export const PIECE_SIZE = 0.7; // world units (256px * .7/256)
export const SKIN_FACES = ['normal', 'forward', 'backward', 'selected', 'jail'] as const;
export type SkinFace = (typeof SKIN_FACES)[number];

// 可选角色皮肤，全部来源于 archived_files/rero_chess_assets-master/texture/chess
// 每个文件夹即一个角色：名字 = 文件夹名（不可更改），选角色即绑定名字，故天然不可重复。
export const SKIN_NAMES = [
  'CJY_e', 'Mos', 'Pugwit巴哥白', 'valera',
  '一只略', '一只阿魇', '一般路过苦米', '关注娘',
  '十七', '普通的棋子娘', '普通的熊猫人', '本子魔法使',
  '机鱼吐司', '棠棠猫', '璃子', '纸鸽', '蓝飘飘', '豚豚',
  '铅笔略', '长相潦草的幽灵', '饭勺',
] as const;
export type SkinName = (typeof SKIN_NAMES)[number];

// 角色颜色按选中的顺序轮转，保证不同角色颜色不同
export const PLAYER_COLORS = [
  'COLOR.LB', 'COLOR.LM', 'COLOR.dL', 'COLOR.LR', 'COLOR.LD', 'COLOR.L',
] as const;