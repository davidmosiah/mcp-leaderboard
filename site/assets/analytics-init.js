window.va = window.va || function () {
  (window.vaq = window.vaq || []).push(arguments);
};

document.querySelectorAll('link[data-async-font]').forEach(function (link) {
  link.media = 'all';
});
