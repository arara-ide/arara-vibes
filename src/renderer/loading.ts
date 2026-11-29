export class Loading {
  private bootAt = Date.now();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private show: (loading: boolean) => void, private failed: () => void, private minimum = 2000) {}

  set(loading: boolean) {
    clearTimeout(this.timer);
    const wait = this.bootAt + this.minimum - Date.now();
    if (!loading && wait > 0) { this.timer = setTimeout(() => this.set(false), wait); return; }
    this.show(loading);
    if (loading) this.timer = setTimeout(() => { this.show(false); this.failed(); }, 20000);
  }

  dispose() { clearTimeout(this.timer); }
}
