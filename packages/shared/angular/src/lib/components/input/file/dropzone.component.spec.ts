import { HttpEventType, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  UntypedFormControl,
  UntypedFormGroup,
  Validators,
} from '@angular/forms';
import { TranslateModule } from '@ngx-translate/core';

import { Field, FieldType, Model } from '@smartsoft001/models';

import {
  FileDropzoneAttachment,
  InputFileDropzoneComponent,
} from './dropzone.component';
import { FormFactory } from '../../../factories';
import { IModelLabelProvider } from '../../../providers';
import {
  FILE_SERVICE_CONFIG,
  FileService,
  StyleService,
} from '../../../services';
import { FormComponent } from '../../form';

@Model({})
class UploadModel {
  @Field({ type: FieldType.file, possibilities: '.PDF, image/*, text/plain' })
  files: FileDropzoneAttachment[] = [];
}

function dispatchFiles(
  target: HTMLElement,
  eventName: 'change' | 'drop',
  files: File[],
) {
  const event = new Event(eventName, { bubbles: true, cancelable: true });
  if (eventName === 'change') {
    Object.defineProperty(target, 'files', {
      configurable: true,
      value: files,
    });
  } else {
    Object.defineProperty(event, 'dataTransfer', { value: { files } });
  }
  target.dispatchEvent(event);
  return event;
}

describe('@smartsoft001/shared-angular: InputFileDropzoneComponent', () => {
  let fixture: ComponentFixture<FormComponent<UploadModel>>;
  let control: UntypedFormControl;
  let element: HTMLElement;
  let http: HttpTestingController;

  const pdf = new File(['sample'], 'result.PdF');
  const png = new File(['sample'], 'image.png', { type: 'image/png' });
  const text = new File(['sample'], 'notes', { type: 'text/plain' });
  const zip = new File(['sample'], 'bundle.zip', { type: 'application/zip' });

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [FormComponent, TranslateModule.forRoot()],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        FileService,
        { provide: FILE_SERVICE_CONFIG, useValue: { apiUrl: '/test-api' } },
        { provide: FormFactory, useValue: {} },
        { provide: StyleService, useValue: { init: jest.fn() } },
        {
          provide: IModelLabelProvider,
          useValue: { get: () => signal('Files') },
        },
      ],
    });
    control = new UntypedFormControl([], Validators.required);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(FormComponent<UploadModel>);
    fixture.componentRef.setInput('options', {
      model: new UploadModel(),
      show: true,
      control: new UntypedFormGroup({ files: control }),
      inputComponents: { files: InputFileDropzoneComponent },
    });
    fixture.detectChanges();
    element = fixture.nativeElement;
  });

  afterEach(() => http.verify());

  const request = (file: File) =>
    http.expectOne(
      (req) =>
        req.url === '/test-api/attachments' &&
        req.body.get('file')?.name === file.name,
    );
  const attachment = (file: File) => ({ id: file.name, fileName: file.name });

  it('tracks each upload independently and emits attachments only after server confirmation', () => {
    const input = element.querySelector<HTMLInputElement>('input[type=file]')!;
    const change = jest.fn();
    fixture.componentInstance.valueChange.subscribe(change);

    expect(input.multiple).toBe(true);
    expect(input.accept).toBe('.PDF, image/*, text/plain');
    dispatchFiles(input, 'change', [pdf, zip, png]);
    const pdfRequest = request(pdf);
    const pngRequest = request(png);
    expect(pdfRequest.request.reportProgress).toBe(true);
    pdfRequest.event({
      type: HttpEventType.UploadProgress,
      loaded: 25,
      total: 100,
    });
    pngRequest.event({
      type: HttpEventType.UploadProgress,
      loaded: 60,
      total: 100,
    });
    fixture.detectChanges();

    expect(control.value).toEqual([]);
    expect(
      element
        .querySelector('progress[aria-label="result.PdF"]')
        ?.getAttribute('value'),
    ).toBe('25');
    expect(
      element
        .querySelector('progress[aria-label="image.png"]')
        ?.getAttribute('value'),
    ).toBe('60');
    pdfRequest.event({
      type: HttpEventType.UploadProgress,
      loaded: 100,
      total: 100,
    });
    expect(control.value).toEqual([]);
    pdfRequest.flush(attachment(pdf));
    pngRequest.flush(attachment(png));
    fixture.detectChanges();
    expect(change).toHaveBeenLastCalledWith({
      files: [attachment(pdf), attachment(png)],
    });
    expect(control.valid).toBe(true);
    expect(control.dirty && control.touched).toBe(true);
    expect(element.querySelector('[role=status]')?.textContent).toContain(
      zip.name,
    );
    expect(
      Array.from(
        element.querySelectorAll('li > span:first-child'),
        (node) => node.textContent,
      ),
    ).toEqual([pdf.name, png.name]);
  });

  it('appends dropped files and restores required validation when the last file is removed', () => {
    control.setValue([attachment(pdf)]);
    const event = dispatchFiles(
      element.querySelector<HTMLElement>('.dropzone')!,
      'drop',
      [text, zip],
    );
    request(text).flush(attachment(text));
    fixture.detectChanges();
    expect(event.defaultPrevented).toBe(true);
    expect(control.value).toEqual([attachment(pdf), attachment(text)]);

    element.querySelector<HTMLButtonElement>('li button')?.click();
    fixture.detectChanges();
    element.querySelector<HTMLButtonElement>('li button')?.click();
    expect(control.value).toEqual([]);
    expect(control.hasError('required')).toBe(true);
  });

  it('preserves the current value on a rejected-only drop or disabled control', () => {
    control.setValue([attachment(pdf)]);
    const dropzone = element.querySelector<HTMLElement>('.dropzone')!;
    dispatchFiles(dropzone, 'drop', [zip]);
    expect(control.value).toEqual([attachment(pdf)]);

    control.disable();
    fixture.detectChanges();
    expect(element.querySelector('fieldset')?.disabled).toBe(true);
    dispatchFiles(dropzone, 'drop', [png]);
    expect(control.value).toEqual([attachment(pdf)]);
  });

  it('isolates upload failures and aborts transfers when the form value is reset', () => {
    const dropzone = element.querySelector<HTMLElement>('.dropzone')!;
    dispatchFiles(dropzone, 'drop', [pdf, png, text]);
    const pdfRequest = request(pdf);
    const pngRequest = request(png);
    request(text).flush(attachment(text));
    pdfRequest.flush(null, {
      status: 415,
      statusText: 'Unsupported Media Type',
    });
    fixture.detectChanges();
    expect(element.textContent).toContain('INPUT.uploadFailed');
    expect(control.value).toEqual([attachment(text)]);

    control.reset([]);
    fixture.detectChanges();
    expect(pngRequest.cancelled).toBe(true);
    expect(element.querySelectorAll('li')).toHaveLength(0);
  });

  it('does not submit the form when Enter is released on the file picker button', () => {
    const submit = jest.fn();
    fixture.componentInstance.invokeSubmit.subscribe(submit);
    element
      .querySelector('button')
      ?.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }),
      );
    expect(submit).not.toHaveBeenCalled();
  });
});
