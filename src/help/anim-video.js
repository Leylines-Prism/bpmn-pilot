// Pages d'aide : les animations sont des vidéos muettes en boucle. Elles ne jouent que
// lorsqu'elles sont visibles. Avec « réduire les animations » activé dans le système, elles
// restent à l'arrêt et le lecteur apparaît pour les lancer à la demande.

const videos = [...document.querySelectorAll('figure.fig-anim video')]
if (videos.length) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const video of videos) video.controls = true
  } else {
    const watcher = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) target.play().catch(() => {})
        else target.pause()
      }
    }, { threshold: 0.25 })
    for (const video of videos) watcher.observe(video)
  }
}
