import { isMarkdownFilePath } from '../../domain/file-kind.js';

/**
 * Decides when the Page (visual) editor is mounted for the current file. It is created the
 * first time a synced Markdown session is shown in the Page view, kept while the user flips
 * between views, and replaced when the session changes.
 */
export class VisualEditorController {
  constructor({
    container,
    getCurrentFilePath,
    getSession,
    getView,
    loadVisualEditor,
    onError = (error) => console.error('[visual-editor]', error),
    onOpenWikiLink = () => {},
    onRequestMarkdownView = () => {},
  }) {
    this.container = container;
    this.getCurrentFilePath = getCurrentFilePath;
    this.getSession = getSession;
    this.getView = getView;
    this.loadVisualEditor = loadVisualEditor;
    this.onError = onError;
    this.onOpenWikiLink = onOpenWikiLink;
    this.onRequestMarkdownView = onRequestMarkdownView;
    this.editor = null;
    this.editorSession = null;
    this.pending = Promise.resolve();
    this.waitingSession = null;
  }

  sync() {
    this.pending = this.pending.then(() => this.syncNow()).catch((error) => this.onError(error));
    return this.pending;
  }

  whenIdle() {
    return this.pending;
  }

  async syncNow() {
    const session = this.getSession();
    const isMarkdown = isMarkdownFilePath(this.getCurrentFilePath() ?? '');

    if (this.editor && (this.editorSession !== session || !isMarkdown)) {
      await this.destroyEditor();
    }
    if (!session || !isMarkdown || this.editor) {
      return;
    }
    if (this.getView() !== 'visual') {
      return;
    }
    if (!session.isInitialSyncComplete?.()) {
      if (this.waitingSession !== session) {
        this.waitingSession = session;
        void Promise.resolve(session.waitForInitialSync?.()).then(() => {
          if (this.waitingSession === session) {
            this.waitingSession = null;
            void this.sync();
          }
        });
      }
      return;
    }

    const VisualEditor = await this.loadVisualEditor();
    if (this.getSession() !== session) {
      return;
    }
    const editor = new VisualEditor({
      container: this.container,
      onError: this.onError,
      onOpenWikiLink: (target) => this.onOpenWikiLink(target),
      onRequestMarkdownView: (request) => this.onRequestMarkdownView(request),
      ytext: session.ytext,
    });
    this.editor = editor;
    this.editorSession = session;
    await editor.mount();
  }

  async destroyEditor() {
    const editor = this.editor;
    this.editor = null;
    this.editorSession = null;
    await editor?.destroy();
  }

  focus() {
    this.editor?.focus?.();
  }

  destroy() {
    this.waitingSession = null;
    this.pending = this.pending.then(() => this.destroyEditor()).catch((error) => this.onError(error));
    return this.pending;
  }
}
