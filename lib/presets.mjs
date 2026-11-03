export const PRESETS = [
  { id: 'battle', name: '孙悟空大战杨戬', prompt: '使用 HTML 创建一个孙悟空大战杨戬的 2D 动画。用 Canvas 绘制人物和场景，包含金箍棒与三尖两刃刀交锋、技能特效、镜头震动、血条，以及暂停和重新播放按钮。' },
  { id: 'solar', name: '交互式太阳系', prompt: '使用 HTML 创建一个可交互的太阳系。绘制太阳与八大行星的公转动画，点击行星查看名称与简介，支持调整运行速度和暂停。' },
  { id: 'timer', name: '番茄钟', prompt: '使用 HTML 创建一个简洁的番茄钟。支持 25 分钟专注、5 分钟休息、自定义时长、开始、暂停与重置，显示圆形进度。' }
];
export function findPreset(id) {
  if (!id) return null;
  const preset = PRESETS.find(p => p.id === id);
  if (!preset) throw new Error('找不到这个预设，请刷新页面后重试。');
  return preset;
}
export function presetStem(name, date = new Date()) {
  const safeName = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0, 60).replace(/[. ]+$/, '') || '作品';
  const pad = value => String(value).padStart(2, '0');
  return safeName + '-' + pad(date.getMonth() + 1) + '月' + pad(date.getDate()) + '日' + pad(date.getHours()) + '时';
}
