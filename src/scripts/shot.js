/**
 * 一键保存图片
 * 用法：saveShot(el, '资金流入流出图')
 * - 用 html2canvas 把整个组件（标题、图、表）截图
 * - 自动触发下载；同时弹出预览层，手机可长按图片保存
 */
export async function saveShot(el, name = '截图') {
  if (!el) return;
  const { toPng } = await import('html-to-image');
  let bodyBg = getComputedStyle(document.body).backgroundColor;
  if (!bodyBg || bodyBg === 'rgba(0, 0, 0, 0)' || bodyBg === 'transparent') bodyBg = '#ffffff';
  const btns = [...el.querySelectorAll('.shot-btn')];
  const saved = btns.map((b) => b.style.visibility);
  btns.forEach((b) => (b.style.visibility = 'hidden'));
  let url = '';
  try {
    url = await toPng(el, {
      backgroundColor: bodyBg,
      pixelRatio: Math.max(3, window.devicePixelRatio || 1),
      cacheBust: true,
    });
  } finally {
    btns.forEach((b, i) => (b.style.visibility = saved[i] || ''));
  }
  const date = new Date().toISOString().slice(0, 10);
  const filename = `${name}-${date}.png`;

  // 自动下载
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch {}

  // 弹出预览层，方便手机长按保存/分享
  const old = document.querySelector('.shot-modal');
  if (old) old.remove();
  const modal = document.createElement('div');
  modal.className = 'shot-modal';
  modal.innerHTML =
    '<div class="shot-modal__panel">' +
    `<div class="shot-modal__bar"><span>${name}</span><span class="shot-modal__btns"><a class="shot-modal__btn" href="${url}" download="${filename}">下载图片</a><button class="shot-modal__btn" type="button">关闭</button></span></div>` +
    `<img class="shot-modal__img" src="${url}" alt="${name}" />` +
    '</div>';
  modal.addEventListener('click', (e) => {
    if (e.target === modal || (e.target && e.target.textContent === '关闭')) modal.remove();
  });
  document.body.appendChild(modal);
}
