const status = document.querySelector('#android-release-status');

try {
  const response = await fetch('/api/android-release', { cache: 'no-store' });
  if (!response.ok) throw new Error();
  const { release } = await response.json();
  if (release) {
    const size = release.size >= 1048576 ? `${(release.size / 1048576).toFixed(1)} MB` : `${Math.ceil(release.size / 1024)} KB`;
    status.textContent = `安卓版本 ${release.versionName} · ${size}`;
    document.querySelector('#android-release-summary').textContent = release.notes;
    document.querySelector('#android-release-notes').hidden = false;
    document.querySelector('#android-download-link').hidden = false;
    document.querySelector('#android-install-help').hidden = false;
  } else status.textContent = '安卓 App 暂未发布';
} catch {
  status.textContent = '暂时无法读取版本，请稍后刷新页面';
}
