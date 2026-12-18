if (navigator.userAgent.includes('MoumouAndroid')) {
  document.querySelector('.manual-word').hidden = true;
} else {
  document.querySelector('.manual-word').addEventListener('click', () => window.print());
}
