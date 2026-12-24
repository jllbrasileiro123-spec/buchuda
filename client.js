if (!sessionStorage.getItem('atualizou')) {
  sessionStorage.setItem('atualizou', '1');
  fetch(location.href, { cache: 'reload' }).then(() => location.reload());
}
