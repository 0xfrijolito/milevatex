import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { defaultKeymap } from '@codemirror/commands';
import { latex } from 'codemirror-lang-latex';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { initCollaboration } from './collaboration.js';
import { createCompilerBridge } from './compiler-bridge.js';
import { exportProjectZip } from './exporter.js';

/**
 * Application entry point (minimal valid scaffold — expanded by Agent 1).
 */
function bootstrap() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const collab = initCollaboration();
  const compiler = createCompilerBridge();

  const roomBadge = document.getElementById('room-badge');
  if (roomBadge) {
    roomBadge.textContent = `ROOM: #${collab.roomId}`;
  }

  const editorContainer = document.getElementById('editor-container');
  let editorView = null;
  if (editorContainer) {
    editorView = new EditorView({
      state: EditorState.create({
        doc: collab.mainText.toString(),
        extensions: [
          keymap.of([...yUndoManagerKeymap, ...defaultKeymap]),
          latex({ enableLinting: false, enableTooltips: false }),
          yCollab(collab.mainText, collab.awareness, { undoManager: collab.undoManager }),
        ],
      }),
      parent: editorContainer,
    });
  }

  const compileBtn = document.getElementById('btn-compile');
  const exportBtn = document.getElementById('btn-export');
  const pdfFrame = document.getElementById('pdf-preview');

  compileBtn?.addEventListener('click', async () => {
    const result = await compiler.compile(collab.getSnapshot());
    if (result.ok && result.pdfUrl && pdfFrame) {
      pdfFrame.src = result.pdfUrl;
    }
  });

  exportBtn?.addEventListener('click', async () => {
    await exportProjectZip({
      filesMap: collab.filesMap,
      mainTex: collab.mainText.toString(),
      pdfBytes: compiler.getLastPdfBytes(),
      filename: 'project.zip',
    });
  });

  window.addEventListener('beforeunload', () => {
    editorView?.destroy();
    compiler.destroy();
    collab.destroy();
  });
}

bootstrap();
