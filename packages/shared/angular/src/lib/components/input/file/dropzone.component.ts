import { HttpEventType, type HttpEvent } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InjectionToken,
  signal,
} from '@angular/core';
import { UntypedFormControl, ValueChangeEvent } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import {
  catchError,
  defer,
  EMPTY,
  finalize,
  mergeMap,
  Observable,
  Subject,
  takeUntil,
  tap,
} from 'rxjs';

import { ModelLabelPipe } from '../../../pipes';
import { FileService } from '../../../services';
import { InputBaseComponent } from '../base/base.component';

export interface FileDropzoneAttachment {
  id: string;
  fileName: string;
}

export const FILE_DROPZONE_UPLOAD = new InjectionToken<
  (file: File) => Observable<HttpEvent<FileDropzoneAttachment>>
>('FILE_DROPZONE_UPLOAD');

interface Upload {
  file: File;
  control: UntypedFormControl;
  cancel: Subject<void>;
  state: 'queued' | 'uploading' | 'error';
  percent: number | null;
}

@Component({
  selector: 'smart-input-file-dropzone',
  template: `
    @if (control) {
      <fieldset [class]="cssClass()" [disabled]="control.disabled">
        <legend>
          {{
            control.parent?.value
              | smartModelLabel
                : internalOptions.fieldKey
                : $any(internalOptions.model)?.constructor
          }}
          @if (required) {
            <span aria-hidden="true">*</span>
          }
        </legend>
        <div
          class="dropzone"
          [class.drag-over]="dragOver()"
          (dragover)="onDragOver($event)"
          (dragleave)="onDragLeave($event)"
          (drop)="onDrop($event)"
        >
          <span>{{ 'INPUT.dropFilesHereOr' | translate }}</span>
          <button
            type="button"
            (click)="picker.click()"
            (keyup.enter)="$event.stopPropagation()"
          >
            {{ 'browse' | translate }}
          </button>
          @if (accept()) {
            <small>{{ accept() }}</small>
          }
          <input
            #picker
            type="file"
            multiple
            hidden
            [attr.accept]="accept() || null"
            (change)="onSelect(picker)"
          />
        </div>
        @if (attachments.length || uploads().length) {
          <ul>
            @for (file of attachments; track $index) {
              <li>
                <span>{{ file.fileName }}</span>
                <span class="upload-status">100%</span>
                @if (removeUploaded()) {
                  <button
                    type="button"
                    (click)="remove($index)"
                    (keyup.enter)="$event.stopPropagation()"
                    [attr.aria-label]="
                      ('delete' | translate) + ' ' + file.fileName
                    "
                  >
                    {{ 'delete' | translate }}
                  </button>
                }
              </li>
            }
            @for (upload of uploads(); track upload.cancel) {
              <li>
                <span>{{ upload.file.name }}</span>
                <span class="upload-status">
                  @switch (upload.state) {
                    @case ('queued') {
                      {{ 'INPUT.uploadQueued' | translate }}
                    }
                    @case ('uploading') {
                      @if (upload.percent !== null) {
                        {{ upload.percent }}%
                      } @else {
                        {{ 'INPUT.uploading' | translate }}
                      }
                    }
                    @case ('error') {
                      <span role="status">{{
                        'INPUT.uploadFailed' | translate
                      }}</span>
                    }
                  }
                </span>
                @if (upload.state === 'uploading') {
                  <progress
                    max="100"
                    [attr.value]="upload.percent"
                    [attr.aria-label]="upload.file.name"
                  ></progress>
                }
                <button
                  type="button"
                  (click)="cancel(upload)"
                  (keyup.enter)="$event.stopPropagation()"
                  [attr.aria-label]="
                    ('delete' | translate) + ' ' + upload.file.name
                  "
                >
                  {{ 'delete' | translate }}
                </button>
              </li>
            }
          </ul>
        }
        <div role="status">
          @if (rejected().length) {
            {{ 'INPUT.ERRORS.invalidFileType' | translate }}:
            {{ rejected().join(', ') }}
          }
        </div>
      </fieldset>
    }
  `,
  styles: `
    fieldset {
      min-inline-size: 0;
    }
    legend {
      font-weight: 500;
    }
    .dropzone {
      margin-block-start: 0.5rem;
      padding: 1rem;
      border: 1px dashed currentColor;
      border-radius: 0.5rem;
      text-align: center;
    }
    .drag-over {
      outline: 2px solid currentColor;
    }
    button {
      color: inherit;
      text-decoration: underline;
    }
    button:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.6;
    }
    small {
      display: block;
      margin-block-start: 0.25rem;
    }
    ul {
      margin-block: 0.5rem;
      padding-inline-start: 1.25rem;
    }
    li span {
      overflow-wrap: anywhere;
    }
    li button {
      margin-inline-start: 0.5rem;
    }
    .upload-status {
      margin-inline-start: 0.5rem;
      font-variant-numeric: tabular-nums;
    }
    progress {
      display: block;
      inline-size: 100%;
    }
  `,
  imports: [ModelLabelPipe, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InputFileDropzoneComponent<T> extends InputBaseComponent<T> {
  readonly dragOver = signal(false);
  readonly rejected = signal<string[]>([]);
  readonly removeUploaded = input(true);
  readonly uploads = signal<Upload[]>([]);
  private readonly uploader = inject(FILE_DROPZONE_UPLOAD, { optional: true });
  private readonly fileService = this.uploader ? null : inject(FileService);
  private readonly queue = new Subject<Upload>();
  private applyingUpload = false;
  readonly accept = computed(() => {
    const value = this.fieldOptions()?.possibilities;
    return typeof value === 'string' ? value : '';
  });
  private readonly acceptedTypes = computed(() =>
    this.accept()
      .toLowerCase()
      .split(',')
      .map((type) => type.trim())
      .filter(Boolean),
  );
  private readonly boundControl = computed(() => this.options()?.control);

  constructor() {
    super();
    this.queue
      .pipe(
        mergeMap((upload) => this.send(upload), 3),
        takeUntil(this.destroy$),
      )
      .subscribe();
    effect((onCleanup) => {
      const subscription = this.boundControl()?.events.subscribe((event) => {
        if (event instanceof ValueChangeEvent && !this.applyingUpload)
          this.clearUploads();
        if (this.boundControl()?.disabled) this.dragOver.set(false);
        this.cd.markForCheck();
      });
      onCleanup(() => {
        subscription?.unsubscribe();
        this.clearUploads();
      });
    });
  }

  get attachments(): FileDropzoneAttachment[] {
    const value = this.control.value;
    return Array.isArray(value) ? value : [];
  }

  onSelect(input: HTMLInputElement): void {
    const files = Array.from(input.files ?? []);
    input.value = '';
    this.add(files);
  }

  onDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = this.control.disabled ? 'none' : 'copy';
    this.dragOver.set(!this.control.disabled);
  }

  onDragLeave(event: DragEvent): void {
    const target = event.currentTarget;
    if (
      target instanceof HTMLElement &&
      event.relatedTarget instanceof Node &&
      target.contains(event.relatedTarget)
    )
      return;
    this.dragOver.set(false);
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragOver.set(false);
    this.add(Array.from(event.dataTransfer?.files ?? []));
  }

  remove(index: number): void {
    if (this.control.disabled) return;
    this.update(this.attachments.filter((_, position) => position !== index));
  }

  cancel(upload: Upload): void {
    if (this.control.disabled) return;
    this.removeUpload(upload);
    upload.cancel.next();
    upload.cancel.complete();
  }

  private add(files: File[]): void {
    if (this.control.disabled || files.length === 0) return;

    const accepted: File[] = [];
    const rejected: string[] = [];
    for (const file of files) {
      if (this.matchesAccept(file)) accepted.push(file);
      else rejected.push(file.name);
    }
    this.rejected.set(rejected);
    const uploads = accepted.map((file): Upload => ({
      file,
      control: this.formControl,
      cancel: new Subject<void>(),
      state: 'queued',
      percent: null,
    }));
    this.uploads.update((rows) => [...rows, ...uploads]);
    for (const upload of uploads) this.queue.next(upload);
  }

  private send(upload: Upload) {
    if (!this.uploads().some((row) => row.cancel === upload.cancel))
      return EMPTY;
    this.updateUpload(upload, { state: 'uploading' });
    return defer(() =>
      this.uploader
        ? this.uploader(upload.file)
        : this.fileService!.uploadEvents<FileDropzoneAttachment>(upload.file),
    ).pipe(
      takeUntil(upload.cancel),
      tap((event) => {
        if (event.type === HttpEventType.UploadProgress && event.total) {
          const percent = Math.min(
            99,
            Math.floor((100 * event.loaded) / event.total),
          );
          this.updateUpload(upload, { percent });
        }
        if (
          event.type === HttpEventType.Response &&
          typeof event.body?.id === 'string' &&
          typeof event.body.fileName === 'string'
        ) {
          this.removeUpload(upload);
          if (
            this.boundControl() === upload.control &&
            upload.control.enabled
          ) {
            this.update([...this.attachments, event.body]);
          }
        }
      }),
      catchError(() => EMPTY),
      finalize(() => this.updateUpload(upload, { state: 'error' })),
    );
  }

  private updateUpload(
    upload: Upload,
    changes: Partial<Pick<Upload, 'state' | 'percent'>>,
  ): void {
    this.uploads.update((rows) =>
      rows.map((row) =>
        row.cancel === upload.cancel ? { ...row, ...changes } : row,
      ),
    );
  }

  private removeUpload(upload: Upload): void {
    this.uploads.update((rows) =>
      rows.filter((row) => row.cancel !== upload.cancel),
    );
  }

  private clearUploads(): void {
    const uploads = this.uploads();
    this.uploads.set([]);
    this.rejected.set([]);
    for (const upload of uploads) {
      upload.cancel.next();
      upload.cancel.complete();
    }
  }

  private matchesAccept(file: File): boolean {
    const types = this.acceptedTypes();
    const name = file.name.toLowerCase();
    const mime = file.type.toLowerCase();
    return (
      types.length === 0 ||
      types.some((type) => {
        if (type.startsWith('.')) return name.endsWith(type);
        if (type.endsWith('/*')) return mime.startsWith(type.slice(0, -1));
        return mime === type;
      })
    );
  }

  private update(files: FileDropzoneAttachment[]): void {
    this.control.markAsDirty();
    this.control.markAsTouched();
    this.applyingUpload = true;
    try {
      this.formControl.setValue(files);
    } finally {
      this.applyingUpload = false;
    }
  }
}
