export class FilenameLabel {
  readonly node = document.createElement('span');
  private readonly text = document.createElement('span');

  constructor() {
    this.node.className = 'filename-label';
    this.text.className = 'filename-text';
    this.node.append(this.text);
  }

  set(name: string): void {
    if (this.text.textContent !== name) this.text.textContent = name;
  }
}
