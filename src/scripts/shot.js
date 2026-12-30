/**
 * 一键保存图片
 * 用法：saveShot(el, '资金流入流出图')
 * - 用 html2canvas 把整个组件（标题、图、表）截图
 * - 自动触发下载；同时弹出预览层，手机可长按图片保存
 */
export async function saveShot(el, name = '截图') {
  if (!el) return;
  const { default: html2canvas } = await import('html2canvas');
  const w = Math.max(el.scrollWidth, el.clientWidth);
  const h = Math.max(el.scrollHeight, el.clientHeight);
  const sid = 'shot_' + Date.now();
  el.setAttribute('data-shot-target', sid);
  let bodyBg = getComputedStyle(document.body).backgroundColor;
  if (!bodyBg || bodyBg === 'rgba(0, 0, 0, 0)' || bodyBg === 'transparent') bodyBg = '#ffffff';
  let canvas;
  try {
    canvas = await html2canvas(el, {
      backgroundColor: bodyBg,
      scale: Math.min(2, Math.max(1.5, window.devicePixelRatio || 1)),
      width: w,
      height: h,
      windowWidth: Math.max(w + 32, window.innerWidth),
      windowHeight: Math.max(h + 32, window.innerHeight),
      scrollX: 0,
      scrollY: -window.scrollY,
      useCORS: true,
      logging: false,
      onclone(doc) {
        doc.querySelectorAll('.shot-btn').forEach((b) => (b.style.display = 'none'));
        const t = doc.querySelector(`[data-shot-target="${sid}"]`);
        if (t) {
          t.style.width = w + 'px';
          t.style.maxWidth = 'none';
          t.style.overflow = 'visible';
        }
      },
    });
  } finally {
    el.removeAttribute('data-shot-target');
  }
  const url = canvas.toDataURL('image/png');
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
