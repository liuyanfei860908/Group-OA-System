import { api } from './client.js';
import { btn, icon } from './ui.js';

export const androidApp = navigator.userAgent.includes('MoumouAndroid');

export function browserQrToggle() {
  return '<div class="login-alternate"><button type="button" data-qr-open aria-controls="login-qr-panel">' +
    '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
    '<rect x="3" y="3" width="6.5" height="6.5" rx="1"/><rect x="14.5" y="3" width="6.5" height="6.5" rx="1"/>' +
    '<rect x="3" y="14.5" width="6.5" height="6.5" rx="1"/><path d="M14 14h3v3h4v4m-7-3v3h3m4-7h.01"/></svg>扫码登录</button></div>';
}

export function browserQrMarkup() {
  return '<section id="login-qr-panel" class="login-form qr-login" aria-labelledby="login-qr-heading" hidden>' +
    '<header><h2 id="login-qr-heading">扫码登录</h2>' +
    '<p>打开已登录的安卓 App，在账号菜单点「扫码登录」。</p></header>' +
    '<div class="qr-login-frame"><img class="qr-login-code" alt="App 登录二维码" hidden></div>' +
    '<p class="qr-login-status" role="status"></p>' +
    '<div class="button-group">' + btn('刷新二维码', 'data-qr-refresh') + '</div>' +
    '<div class="login-alternate"><button type="button" data-qr-back aria-controls="login-form">' + icon('lock') + '账号登录</button></div></section>';
}

export function bindBrowserQr(root, onLogin) {
  const form = root.querySelector('#login-form');
  const panel = root.querySelector('.qr-login');
  const image = panel.querySelector('img');
  const status = panel.querySelector('[role=status]');
  const refresh = panel.querySelector('[data-qr-refresh]');
  const back = panel.querySelector('[data-qr-back]');
  let request, timer;

  function stop() {
    request?.abort();
    clearTimeout(timer);
  }
  async function generate() {
    stop();
    request = new AbortController();
    const controller = request;
    refresh.disabled = true;
    image.hidden = true;
    status.textContent = '正在生成二维码…';
    try {
      const challenge = await api('/login/qr', { method: 'POST', data: {}, signal: controller.signal });
      if (controller.signal.aborted) return;
      image.src = challenge.image;
      image.hidden = false;
      status.textContent = '扫码后请在 App 上确认登录。';
      const end = performance.now() + 120000;
      async function poll() {
        if (controller.signal.aborted) return;
        if (performance.now() >= end) {
          image.hidden = true;
          status.textContent = '二维码已过期，请重新获取。';
          return;
        }
        try {
          const result = await api('/login/qr/redeem', { method: 'POST', data: { id: challenge.id }, signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!result.pending) return await onLogin(result);
          timer = setTimeout(poll, 1400);
        } catch (error) {
          if (!controller.signal.aborted) {
            status.textContent = error.message;
            image.hidden = true;
          }
        }
      }
      timer = setTimeout(poll, 1400);
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    } finally {
      if (!controller.signal.aborted) refresh.disabled = false;
    }
  }
  root.querySelector('[data-qr-open]').onclick = () => {
    form.hidden = true;
    panel.hidden = false;
    back.focus({ preventScroll: true });
    void generate();
  };
  refresh.onclick = generate;
  back.onclick = () => {
    stop();
    panel.hidden = true;
    form.hidden = false;
    form.querySelector('[name=username]').focus({ preventScroll: true });
  };
  return stop;
}

let decoderRequest;
function loadDecoder() {
  if (!decoderRequest) {
    decoderRequest = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/jsqr-1.4.0.js';
      script.onload = () => typeof window.jsQR === 'function' ? resolve(window.jsQR) : reject(new Error('无法加载二维码识别器。'));
      script.onerror = () => reject(new Error('无法加载二维码识别器。'));
      document.head.append(script);
    }).catch(error => {
      decoderRequest = undefined;
      throw error;
    });
  }
  return decoderRequest;
}

export function scanLoginQr(form) {
  const dialog = form.closest('dialog');
  const video = form.querySelector('video');
  const status = form.querySelector('[data-scan-status]');
  const submit = form.querySelector('button[type=submit]');
  let stream, frame, stopped = false;
  function stop() {
    stopped = true;
    clearTimeout(frame);
    stream?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    window.removeEventListener('pagehide', stop);
  }
  dialog.addEventListener('close', stop, { once: true });
  window.addEventListener('pagehide', stop, { once: true });
  submit.disabled = true;
  void (async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前 App 无法访问摄像头。');
      const decoder = await loadDecoder();
      if (stopped || !form.isConnected) return;
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 } }, audio: false });
      if (stopped || !form.isConnected) return stop();
      video.srcObject = stream;
      await video.play();
      if (stopped || !form.isConnected) return stop();
      status.textContent = '请将浏览器登录页的二维码放在取景框内。';
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true });
      function scan() {
        if (stopped || !form.isConnected) return stop();
        if (!document.hidden && video.readyState >= 2 && video.videoWidth) {
          const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          const image = context.getImageData(0, 0, canvas.width, canvas.height);
          const match = decoder(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data.match(/^moumou-login:([\w-]{32})$/);
          if (match) {
            form.elements.id.value = match[1];
            stop();
            video.hidden = true;
            status.textContent = '将使用当前账号登录显示此二维码的浏览器，请确认这是你的登录请求。';
            submit.disabled = false;
            return;
          }
        }
        frame = setTimeout(scan, 180);
      }
      scan();
    } catch (error) {
      if (!stopped && form.isConnected) status.textContent = error.name === 'NotAllowedError'
        ? '请允许 App 使用摄像头后重新扫码。' : '无法打开扫码功能，请重试。';
      stop();
    }
  })();
}
