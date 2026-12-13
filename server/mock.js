/**
 * 离线演示模式（LLM_MODE=mock）。
 *
 * 用途有两个：
 *   1) 没有 API Key 也能把网站跑起来、演示交互与流式输出；
 *   2) 作为"基线对照组"——它只覆盖 6 类高频问题，回答是固定的，
 *      正好能说明第 6 章里"规则模板的局限性"。
 *
 * 这里的回答内容严格对应教材级事实（共阳段码表、74HC138 地址组合、C51 语法），
 * 不涉及任何虚构引脚；无法确定的编号统一提示"以开发板丝印为准"。
 */

const CODE_SCAN = [
  '#include <reg52.h>',
  'typedef unsigned char u8;',
  'typedef unsigned int  u16;',
  '',
  '/* 共阳数码管段码 0~9：位为 0 时对应段点亮 */',
  'u8 code SegCode[10] = {0xC0,0xF9,0xA4,0xB0,0x99,0x92,0x82,0xF8,0x80,0x90};',
  '',
  'sbit HC138_A = P2^2;',
  'sbit HC138_B = P2^3;',
  'sbit HC138_C = P2^4;',
  '',
  'void Delay1ms(void)          /* 约 1ms @11.0592MHz */',
  '{',
  '    u8 i = 2, j = 199;',
  '    do { while (--j); } while (--i);',
  '}',
  '',
  '/* pos = 0~7，对应第 1~8 位 */',
  'void SelectDigit(u8 pos)',
  '{',
  '    HC138_C = (pos >> 2) & 0x01;',
  '    HC138_B = (pos >> 1) & 0x01;',
  '    HC138_A =  pos       & 0x01;',
  '}',
  '',
  'void main(void)',
  '{',
  '    u8 i;',
  '    while (1)',
  '    {',
  '        for (i = 0; i < 8; i++)',
  '        {',
  '            P0 = 0xFF;           /* 先消隐，防止上一位残留造成重影 */',
  '            SelectDigit(i);      /* 选位：138 输出低电平有效 */',
  '            P0 = SegCode[i];     /* 送段码，共阳低电平点亮 */',
  '            Delay1ms();',
  '        }',
  '    }',
  '}',
].join('\n');

const CODE_SEGMENT = [
  '/* 共阳（低电平点亮）：0~9 */',
  'u8 code SegCommonAnode[10] = {0xC0,0xF9,0xA4,0xB0,0x99,0x92,0x82,0xF8,0x80,0x90};',
  '',
  '/* 共阴（高电平点亮）：0~9，即共阳表按位取反 */',
  'u8 code SegCommonCathode[10] = {0x3F,0x06,0x5B,0x4F,0x66,0x6D,0x7D,0x07,0x7F,0x6F};',
  '',
  '/* 判断口诀：0 的字形只有 a~f 六段亮。',
  '   共阳时灭的段为 1 → 0x40 | 0x3F = 0xC0；',
  '   共阴时亮的段为 1 → 0x3F。',
  '   看到 0xC0 家族的表配共阴管，就会出现"该亮的灭、该灭的亮"。 */',
].join('\n');

const CODE_138 = [
  '/* 目标：点亮第 3 位（pos = 2，二进制 010） */',
  '/* 0b010 对应 C=0、B=1、A=0 */',
  'HC138_C = 0;',
  'HC138_B = 1;',
  'HC138_A = 0;',
  '',
  '/* 若 A/B/C 依次接 P2.2/P2.3/P2.4，则等价于 */',
  'P2 = (P2 & 0xE3) | 0x08;',
  '',
  '/* 对照：P2 = 0x02 只把 P2.1 置 1，而 P2.1 并不参与译码，',
  '   三根地址线仍为 000，138 输出 Y0 → 亮的是第 1 位。 */',
].join('\n');

const CODE_HEX = [
  'P0 = 0x40;   /* 正确：数字 0 + 字母 x + 十六进制数字 */',
  '',
  '/* 错误写法 P0 = ox40; 中，首字符是小写字母 o，',
  '   编译器把它当成一个标识符（变量名），于是报',
  '   "undefined identifier \'ox40\'" 而不是语法错误。 */',
].join('\n');

const CODE_SEMICOLON = [
  'switch (key)',
  '{',
  '    case 1:',
  '        P0 = 0xFE;      /* 漏掉这一行末尾的分号 */',
  '    case 2:',
  '        P0 = 0xFD;',
  '        break;',
  '    default:',
  '        break;',
  '}',
  '',
  '/* Keil C51 在 case 1 的语句后找不到分号，会一路吞到下一个 case 才报错，',
  '   于是错误位置显示在 case 2 上，形如 syntax error near \'case\'。',
  '   定位技巧：永远从报错行的上一行末尾开始找分号。 */',
].join('\n');

function section(title, body) {
  return `## ${title}\n${body.trim()}`;
}

function compose({ phenomenon, causes, fix, verify, uncertain }) {
  const list = causes.map((c, i) => `${i + 1}. \`可能性 ${c.level}\` —— ${c.text}`).join('\n');
  return [
    section('现象复述', phenomenon),
    section('根因清单', list),
    section('修正方案', fix),
    section('验证方法', verify),
    section('待核实', uncertain),
  ].join('\n\n');
}

const RULES = [
  {
    id: 'hex-typo',
    test: (q) => /(^|\s)ox[0-9a-f]/i.test(q) || /ox40/i.test(q),
    build: () =>
      compose({
        phenomenon:
          '你写的是 `P0 = ox40;`，想表达十六进制 0x40，但前缀被写成了字母 o 开头的 `ox`。',
        causes: [
          { level: '高', text: '前缀笔误：十六进制前缀必须是数字 0 加小写/大写 x，`ox` 里的 o 是字母，编译器会当作标识符。' },
          { level: '中', text: '从网页、聊天记录或截图里抄代码时，字母 o 与数字 0 在小字号下几乎无法分辨。' },
        ],
        fix: '把字母 o 换成数字 0：\n\n```c\n' + CODE_HEX + '\n```',
        verify:
          '重新编译，`undefined identifier \'ox40\'` 消失；下载后 P0 口高 4 位与 bit6 的电平与预期一致。',
        uncertain: '无。',
      }),
  },
  {
    id: 'semicolon',
    test: (q) => /syntax error|分号|case/i.test(q),
    build: () =>
      compose({
        phenomenon:
          'Keil 报 `syntax error near \'case\'`，但你检查了 switch 的花括号，认为结构是对的。',
        causes: [
          { level: '高', text: '上一个 case 分支的语句末尾漏了分号，编译器一路读到下一个 case 才确认语法错误。' },
          { level: '中', text: '宏定义（#define）末尾多写或漏写分号，展开后把语句截断。' },
          { level: '低', text: '中文字符混入：全角分号"；"、全角括号在编辑器里与半角几乎一样，编译器不认。' },
        ],
        fix: '从报错行的**上一行**末尾开始往上找分号：\n\n```c\n' + CODE_SEMICOLON + '\n```',
        verify:
          '修完重新编译，错误数归零；运行后按键分别点亮不同 LED，switch 分支跳转正常。',
        uncertain:
          '若报错行确实没有上一行能漏分号（例如出现在函数第一行），需要看宏定义展开结果，可用"以文本方式打开 .lst 列表文件"核对。',
      }),
  },
  {
    id: 'hc138',
    test: (q) => /138|译码|位选/.test(q),
    build: () =>
      compose({
        phenomenon:
          '用 74HC138 做位选，想让第 3 位亮，写 `P2 = 0x02`，实际亮的却是第 1 位。',
        causes: [
          { level: '高', text: '地址线错位：138 的 A/B/C 是最低位到最高位，0x02 只把 P2.1 置 1；若 A/B/C 接的是 P2.2/P2.3/P2.4，则地址仍是 000。' },
          { level: '中', text: '使能端无效：E1、E2 为低有效、E3 为高有效，任一使能不对，输出全为高，所有位都不亮。' },
          { level: '低', text: '138 输出低有效，但位选驱动管或限流电阻接错，导致亮错位。' },
        ],
        fix:
          '按目标位的二进制位分别驱动地址线，而不是直接给端口赋值：\n\n```c\n' + CODE_138 + '\n```',
        verify:
          '逐个点亮 8 位，位数从第 1 位递增；用万用表量 138 的 Y0~Y7，被选中位输出接近 0 V，其余接近 VCC。',
        uncertain:
          'A/B/C 具体接哪三个引脚、以及使能端接法，以你的开发板原理图为准；若板上加了反相器，地址顺序会整体取反。',
      }),
  },
  {
    id: 'segment',
    test: (q) => /共阴|共阳|负像|反了|段码表/.test(q),
    build: () =>
      compose({
        phenomenon: '位数与扫描都正常，但数字呈现"负像"——该亮的段灭、该灭的段亮。',
        causes: [
          { level: '高', text: '段码表极性与数码管接法不匹配：用共阴表（0x3F 开头）驱共阳管，或反之。' },
          { level: '中', text: '驱动级反相：板载 74HC245 或三极管做了一级反相，软件极性需再翻一次。' },
          { level: '低', text: '段码口按位取反写成了整体取反，导致 dp 位也被翻。' },
        ],
        fix: '按 0 的字形判断该用哪张表：\n\n```c\n' + CODE_SEGMENT + '\n```',
        verify: '显示 0：共阳管 a~f 六段亮、g 与 dp 灭；若亮的是 g 段而 a~f 灭，说明极性仍反着。',
        uncertain: '若板上位选与段码之间有三极管反相，需要按原理图确认反相次数，再决定用哪张表。',
      }),
  },
  {
    id: 'jumper',
    test: (q) => /跳线帽|LED/.test(q),
    build: () =>
      compose({
        phenomenon: '已拔掉 LED 模块跳线帽，但数码管仍有一半不亮；P0 口段码用万用表量是对的。',
        causes: [
          { level: '高', text: '位选侧仍有冲突：数码管位选与另外的模块（如按键、蜂鸣器、LED 之外的排针）共用端口，跳线帽只拔了一处。' },
          { level: '中', text: 'P0 口作普通 I/O 时内部无上拉，若板上排阻没使能（有的板有 P0 上拉跳线），高电平驱不动，表现为半亮/暗亮。' },
          { level: '低', text: '138 使能端悬空，输出状态不定，个别位被拉低。' },
        ],
        fix:
          '按"先断后测"的顺序排查，不要一次改多处：\n\n1. 只保留数码管模块，把其余模块跳线帽全部拔掉，重新上电观察；\n2. 万用表量 138 的 Y0~Y7，确认未被选中的位为高电平；\n3. 确认 P0 上拉排阻的跳线（若板上有）处于使能状态；\n4. 以上都正常仍半亮，则用示波器看扫描频率是否落在 50 Hz~200 Hz。',
        verify:
          '8 位轮流点亮，无固定位置缺失；示波器上每位占用时间约 1~2 ms，整体刷新不闪烁。',
        uncertain:
          '你这块板上 P0 上拉的实现方式（排阻还是内部弱上拉）、以及 138 使能端是否串了跳线帽，需要看丝印与原理图确认。',
      }),
  },
  {
    id: 'digit-partial',
    test: (q) => /只.*亮|两位|全 ?8|不亮/.test(q),
    build: () =>
      compose({
        phenomenon:
          '六位数码管只有最后两位亮，且显示的都是 8，其余位不亮；段码用共阳表，位选经 74HC138。',
        causes: [
          { level: '高', text: '扫描循环的范围写错了：只扫了最后两位，或位选地址只输出到 Y6/Y7 两路。' },
          { level: '中', text: '显示"全 8"说明段码口给的是 0x00（共阳全亮）：段码数组下标越界或未赋值，读到 0 或随机值。' },
          { level: '低', text: 'LED 模块跳线帽未拔，位选被 LED 支路拉低，只有部分位能拉到有效电平。' },
        ],
        fix:
          '用下面的最小可运行骨架替换现有扫描部分，先把 8 位都点亮成 0，再逐步加业务逻辑：\n\n```c\n' +
          CODE_SCAN +
          '\n```',
        verify:
          '上电后 8 位同时显示 0~7 且无重影；把 `SegCode[i]` 换成固定 `0x3F` 时，8 位应全部显示同样字形。',
        uncertain:
          '位数是 6 位还是 8 位、138 的 A/B/C 与 P2 口的对应关系，需要按你的板子改 `SelectDigit` 与循环上界。',
      }),
  },
];

const FALLBACK = compose({
  phenomenon:
    '你的描述里还缺少定位所需的关键信息，我先给一套通用的排查框架，你补齐信息后我再收敛到具体原因。',
  causes: [
    { level: '高', text: '需要知道：开发板型号、现象（哪几位亮/灭、显示什么字形）、现象是否稳定复现。' },
    { level: '中', text: '需要知道：位选方式（138 译码还是端口直驱）、段码表首值（0xC0 还是 0x3F）。' },
    { level: '低', text: '需要知道：是否已拔掉 LED 等模块跳线帽、烧录时序是否为断电—下载—上电。' },
  ],
  fix:
    '把上述四项补全后重新提问。若手上没有原理图，可以先把现象拍成照片，并贴出 `main` 函数里的扫描循环与段码表。',
  verify: '补齐信息后，回答会收敛到 1~2 个高可能性原因，并给出可直接编译的修正代码。',
  uncertain: '当前缺少硬件与代码细节，上述原因均未经验证。',
});

/** 根据提问匹配最贴近的一条规则；匹配不到时返回通用框架 */
export function mockAnswer(question) {
  const text = String(question || '');
  const hit = RULES.find((rule) => rule.test(text));
  return hit ? hit.build() : FALLBACK;
}

export const mockRuleIds = RULES.map((rule) => rule.id);
