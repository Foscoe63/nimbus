let ctx: AudioContext | null = null

export function playChime(): void {
  try {
    if (!ctx) ctx = new AudioContext()
    const c = ctx
    void c.resume()
    const t = c.currentTime
    ;[880, 1318].forEach((freq, i) => {
      const o = c.createOscillator()
      const g = c.createGain()
      const s = t + i * 0.12
      o.type = 'sine'
      o.frequency.value = freq
      g.gain.setValueAtTime(0.0001, s)
      g.gain.exponentialRampToValueAtTime(0.18, s + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, s + 0.35)
      o.connect(g)
      g.connect(c.destination)
      o.start(s)
      o.stop(s + 0.4)
    })
  } catch {
    /* audio unavailable */
  }
}