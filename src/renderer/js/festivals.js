(function (global) {
  'use strict';

  /**
   * 节日彩蛋注册表（按系统本地日期匹配，month 为 1-12，day 为 1-31）。
   * 以后新增节日只需在 FESTIVALS 里追加一条，无需改动界面逻辑：
   *   {
   *     id: 'xxx', month: 12, day: 25,
   *     brandTitle: '标题栏名称（可选）',
   *     experimentalTitle: '实验性设置卡片标题（可选）',
   *     images: {
   *       titlebarIcon: '标题栏左侧贴图（可选，相对 renderer 的路径或 spruce-asset:// 链接）',
   *       experimentalCard: '实验性设置卡片贴图（可选，显示在卡片标题下方）',
   *     },
   *   }
   */
  const FESTIVALS = [
    {
      id: 'april-fools',
      month: 4,
      day: 1,
      brandTitle: '器动启衫云',
      experimentalTitle: '惊喜！',
      images: {},
    },
  ];

  function getActive(date) {
    const d = date instanceof Date ? date : new Date();
    const month = d.getMonth() + 1;
    const day = d.getDate();
    for (const f of FESTIVALS) {
      if (f.month === month && f.day === day) return f;
    }
    return null;
  }

  function getImages(festival) {
    return (festival && festival.images) || {};
  }

  global.SpruceFestivals = { list: FESTIVALS, getActive, getImages };
})(typeof window !== 'undefined' ? window : globalThis);
