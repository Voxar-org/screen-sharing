type Sinkable = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }

/**
 * Plays remote voices: one hidden, autoplaying <audio> element per peer.
 *
 * Media elements, never WebAudio. An element compensates for clock drift
 * between the stream and the output device; a MediaStreamAudioSourceNode does
 * not, so its buffer — and the latency — grows without bound (measured in
 * dndtable: 700–1000 ms of perceived lag), and WebKit plays remote streams
 * through WebAudio delayed and glitchy (bugs.webkit.org/221334). See
 * docs/media-lessons.md.
 *
 * Output-device selection uses `setSinkId`, which Safari lacks: there the
 * voices play on the system default and nothing can change that.
 */
export class AudioPlayback {
  private elements = new Map<string, HTMLAudioElement>()

  constructor(private readonly container: HTMLElement) {}

  /** Make the elements match the streams: add, re-source and remove. An element
   *  that stays is kept rather than recreated, which would restart playback. */
  sync(streams: ReadonlyMap<string, MediaStream>, outputId: string): void {
    for (const [id, el] of this.elements) {
      if (streams.has(id)) continue
      el.srcObject = null
      el.remove()
      this.elements.delete(id)
    }
    for (const [id, stream] of streams) {
      let el = this.elements.get(id)
      if (!el) {
        el = document.createElement('audio')
        el.autoplay = true
        el.dataset.peer = id
        this.container.append(el)
        this.elements.set(id, el)
      }
      if (el.srcObject !== stream) el.srcObject = stream
      const sinkable = el as Sinkable
      if (sinkable.setSinkId && el.dataset.sink !== outputId) {
        el.dataset.sink = outputId
        void sinkable.setSinkId(outputId).catch(() => {
          // The device vanished or permission was refused; the element keeps
          // playing on whatever it had.
        })
      }
    }
  }

  stop(): void {
    this.sync(new Map(), '')
  }
}
