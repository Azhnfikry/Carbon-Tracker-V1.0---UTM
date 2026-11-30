'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Eye, ImagePlus, Loader2, Palette, RotateCcw, Save, Sparkles, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  BRAND_FONTS,
  COVER_STYLES,
  defaultUserBrand,
  IMAGE_SLOTS,
  MAX_IMAGE_URI_LENGTH,
  MIN_PRINT_DPI,
  printDpi,
  type BrandColours,
  type ImageSlot,
  type UserBrand,
} from '@/lib/report/brand';

// One picture the user added, or one page of a PDF they added.
interface SourceImage {
  id: string;
  name: string;
  full: string; // used in the report
  small: string; // sent to the AI (max 640 px, JPEG)
}

const MAX_SOURCES = 16;
const MAX_PDF_PAGES = 12;
// Long side kept for the report. A landscape photo filling the A4 cover height needs about
// 2,600 px for 150 dpi; logos are printed small.
const PHOTO_MAX_PX = 2600;
const LOGO_MAX_PX = 1600;

const COLOUR_FIELDS: Array<{ key: keyof BrandColours; label: string }> = [
  { key: 'primary', label: 'Primary (headings)' },
  { key: 'accent', label: 'Accent (tabs, cover)' },
  { key: 'dark', label: 'Dark (table headers)' },
  { key: 'neutral', label: 'Neutral (lines)' },
  { key: 'light', label: 'Light (box background)' },
];

// Resizes to at most `max` px on the long side (never enlarges). Images that would exceed the
// per-image size limit are saved as JPEG at a lower quality instead.
function scaled(source: CanvasImageSource, width: number, height: number, max: number, type: 'image/png' | 'image/jpeg'): string {
  const scale = Math.min(1, max / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d')!;
  if (type === 'image/jpeg') {
    context.fillStyle = '#FFFFFF';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const limit = MAX_IMAGE_URI_LENGTH * 0.95;
  if (type === 'image/png') {
    const png = canvas.toDataURL('image/png');
    if (png.length <= limit) return png;
    return scaled(source, width, height, max, 'image/jpeg');
  }
  for (const quality of [0.92, 0.85, 0.78, 0.7]) {
    const jpeg = canvas.toDataURL('image/jpeg', quality);
    if (jpeg.length <= limit) return jpeg;
  }
  return scaled(source, width, height, Math.round(max * 0.8), 'image/jpeg');
}

async function imageSources(file: File): Promise<SourceImage[]> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error(`Could not read ${file.name}.`));
      element.src = url;
    });
    // PNG and WebP keep transparency (logos); other images become JPEG.
    const type = /png|webp/.test(file.type) ? 'image/png' : 'image/jpeg';
    const { naturalWidth: w, naturalHeight: h } = image;
    const full = scaled(image, w, h, type === 'image/png' ? LOGO_MAX_PX : PHOTO_MAX_PX, type);
    return [{ id: crypto.randomUUID(), name: file.name, full, small: scaled(image, w, h, 640, 'image/jpeg') }];
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Renders each PDF page (slides, brand guide) to an image in the browser. Photos inside a
// slide keep at most the resolution they were placed in the PDF with.
async function pdfSources(file: File): Promise<SourceImage[]> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: SourceImage[] = [];
  for (let number = 1; number <= Math.min(doc.numPages, MAX_PDF_PAGES); number++) {
    const page = await doc.getPage(number);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: PHOTO_MAX_PX / Math.max(base.width, base.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
    pages.push({
      id: crypto.randomUUID(),
      name: `${file.name} – page ${number}`,
      full: scaled(canvas, canvas.width, canvas.height, PHOTO_MAX_PX, 'image/jpeg'),
      small: scaled(canvas, canvas.width, canvas.height, 640, 'image/jpeg'),
    });
  }
  return pages;
}

async function readError(response: Response) {
  const data = await response.json().catch(() => ({}));
  return data.error || `Request failed (${response.status})`;
}

export function ReportTemplateEditor({ year }: { year: string | null }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<UserBrand | null>(null);
  const [brand, setBrand] = useState<UserBrand>(defaultUserBrand());
  const [organisationName, setOrganisationName] = useState('');
  const [sources, setSources] = useState<SourceImage[]>([]);
  const [notes, setNotes] = useState('');
  const [rationale, setRationale] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pixelSizes, setPixelSizes] = useState<Map<string, { width: number; height: number }>>(new Map());
  const fileInput = useRef<HTMLInputElement>(null);

  // Pixel size of each chosen image, for the print-quality check.
  useEffect(() => {
    for (const uri of Object.values(brand.images)) {
      if (!uri || pixelSizes.has(uri)) continue;
      const image = new Image();
      image.onload = () =>
        setPixelSizes((current) => new Map(current).set(uri, { width: image.naturalWidth, height: image.naturalHeight }));
      image.src = uri;
    }
  }, [brand.images, pixelSizes]);

  const lowResolution = (slot: ImageSlot) => {
    const uri = brand.images[slot];
    const size = uri ? pixelSizes.get(uri) : undefined;
    if (!size) return null;
    const dpi = printDpi(slot, brand.coverStyle, size.width, size.height);
    return dpi < MIN_PRINT_DPI ? { dpi, size } : null;
  };

  useEffect(() => {
    fetch('/api/report/brand')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!data) return;
        setSaved(data.brand);
        setOrganisationName(data.organisationName);
        setBrand(data.brand || { ...defaultUserBrand(), name: data.organisationName });
      })
      .catch(() => undefined);
  }, []);

  const run = async (label: string, action: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const addFiles = (files: FileList | null) =>
    run('files', async () => {
      const added: SourceImage[] = [];
      for (const file of Array.from(files || [])) {
        if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) added.push(...(await pdfSources(file)));
        else if (file.type.startsWith('image/')) added.push(...(await imageSources(file)));
        else throw new Error(`${file.name} is not a PDF or image.`);
      }
      setSources((current) => [...current, ...added].slice(0, MAX_SOURCES));
      if (fileInput.current) fileInput.current.value = '';
    });

  const buildWithAi = () =>
    run('ai', async () => {
      const response = await fetch('/api/report/brand/suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images: sources.map(({ name, small }) => ({ name, dataUri: small })), notes, organisationName }),
      });
      if (!response.ok) throw new Error(await readError(response));
      const suggestion = (await response.json()) as { brand: UserBrand; slots: Partial<Record<ImageSlot, number>>; rationale: string };
      const images: UserBrand['images'] = {};
      for (const [slot, index] of Object.entries(suggestion.slots)) {
        if (typeof index === 'number' && sources[index]) images[slot as ImageSlot] = sources[index].full;
      }
      setBrand({ ...suggestion.brand, images });
      setRationale(suggestion.rationale);
      setNotice('AI suggestions applied. Check the settings below, then save the template.');
    });

  // Settings first, then each changed image in its own request (together they can exceed the
  // request size limit).
  const save = () =>
    run('save', async () => {
      const response = await fetch('/api/report/brand', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: { ...brand, images: {} } }),
      });
      if (!response.ok) throw new Error(await readError(response));
      let latest = (await response.json()).brand as UserBrand;
      for (const { slot, label } of IMAGE_SLOTS) {
        const value = brand.images[slot] || '';
        if (value === (latest.images[slot] || '')) continue;
        const imageResponse = await fetch('/api/report/brand/image', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slot, dataUri: value }),
        });
        if (!imageResponse.ok) throw new Error(`${label}: ${await readError(imageResponse)}`);
        latest = (await imageResponse.json()).brand;
      }
      setSaved(latest);
      setBrand(latest);
      setNotice('Report template saved. Preview the report to see it.');
    });

  const reset = () =>
    run('reset', async () => {
      const response = await fetch('/api/report/brand', { method: 'DELETE' });
      if (!response.ok) throw new Error(await readError(response));
      setSaved(null);
      setBrand({ ...defaultUserBrand(), name: organisationName });
      setRationale('');
      setNotice('Back to the built-in template.');
    });

  const setColour = (key: keyof BrandColours, value: string) => setBrand((current) => ({ ...current, colours: { ...current.colours, [key]: value } }));
  const setScopeColour = (index: number, value: string) =>
    setBrand((current) => {
      const scopeColours = [...current.scopeColours] as UserBrand['scopeColours'];
      scopeColours[index] = value;
      return { ...current, scopeColours };
    });
  const setSlot = (slot: ImageSlot, value: string) =>
    setBrand((current) => {
      const images = { ...current.images };
      const source = sources.find((item) => item.id === value);
      if (source) images[slot] = source.full;
      else if (value === 'none') delete images[slot];
      return { ...current, images };
    });
  const slotValue = (slot: ImageSlot) => {
    const current = brand.images[slot];
    if (!current) return 'none';
    return sources.find((item) => item.full === current)?.id || 'saved';
  };

  const colourInput = (value: string, onChange: (value: string) => void, id: string) => (
    <div className="flex items-center gap-2">
      <input
        type="color"
        value={value}
        onChange={(event) => onChange(event.target.value.toUpperCase())}
        className="h-9 w-10 cursor-pointer rounded border p-0.5"
        aria-label={id}
      />
      <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} className="font-mono text-xs" maxLength={7} />
    </div>
  );

  const dirty = JSON.stringify(brand) !== JSON.stringify(saved);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Palette className="h-5 w-5" />
              Report template
            </CardTitle>
            <CardDescription>
              {saved
                ? `Your template${saved.name ? ` for ${saved.name}` : ''} is used for the report.`
                : 'The built-in UTM template is used for the report. Create your own from your slides, brand guide or pictures.'}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={saved ? 'default' : 'secondary'}>{saved ? 'Your template' : 'Built-in (UTM)'}</Badge>
            <Button variant="outline" size="sm" onClick={() => setOpen((value) => !value)}>
              {open ? 'Close' : saved ? 'Edit template' : 'Create template'}
            </Button>
          </div>
        </div>
      </CardHeader>

      {open && (
        <CardContent className="space-y-6">
          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {notice && (
            <Alert>
              <CheckCircle2 className="h-4 w-4" />
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          )}

          {/* 1. Brand material */}
          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold">1. Add your brand material</h3>
              <p className="text-xs text-muted-foreground">
                PDF slides or brand guidelines (first {MAX_PDF_PAGES} pages), logos and photos. Up to {MAX_SOURCES} images in total.
              </p>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp"
              multiple
              className="hidden"
              onChange={(event) => addFiles(event.target.files)}
            />
            <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()} disabled={busy !== null || sources.length >= MAX_SOURCES}>
              {busy === 'files' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-2 h-4 w-4" />}
              Add PDF or images
            </Button>
            {sources.length > 0 && (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {sources.map((source, index) => (
                  <div key={source.id} className="group relative overflow-hidden rounded border bg-muted/30">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={source.small} alt={source.name} className="h-20 w-full object-contain" />
                    <p className="truncate px-1 text-[10px] text-muted-foreground" title={source.name}>
                      {index}. {source.name}
                    </p>
                    <button
                      type="button"
                      onClick={() => setSources((current) => current.filter((item) => item.id !== source.id))}
                      className="absolute right-1 top-1 rounded bg-background/80 p-0.5 opacity-0 group-hover:opacity-100"
                      aria-label={`Remove ${source.name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="brand-notes" className="text-xs">
                Notes for the AI (optional)
              </Label>
              <Textarea
                id="brand-notes"
                rows={2}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="e.g. Use the green from our logo as the main colour; the photo of the lobby should be on the cover."
              />
            </div>
            <Button size="sm" onClick={buildWithAi} disabled={busy !== null || sources.length === 0}>
              {busy === 'ai' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
              {busy === 'ai' ? 'Building…' : 'Build with AI'}
            </Button>
            {rationale && <p className="rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">{rationale}</p>}
          </section>

          {/* 2. Settings */}
          <section className="space-y-4">
            <h3 className="text-sm font-semibold">2. Check the template settings</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="brand-name" className="text-xs">Organisation name</Label>
                <Input id="brand-name" value={brand.name} onChange={(event) => setBrand({ ...brand, name: event.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="brand-tagline" className="text-xs">Tagline (optional)</Label>
                <Input id="brand-tagline" value={brand.tagline} onChange={(event) => setBrand({ ...brand, tagline: event.target.value })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Font</Label>
                <Select value={brand.font} onValueChange={(font) => setBrand({ ...brand, font })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {BRAND_FONTS.map((font) => (
                      <SelectItem key={font} value={font}>{font}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Cover style</Label>
                <Select value={brand.coverStyle} onValueChange={(coverStyle) => setBrand({ ...brand, coverStyle })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {COVER_STYLES.map((style) => (
                      <SelectItem key={style.id} value={style.id}>{style.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-medium">Colours</p>
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {COLOUR_FIELDS.map(({ key, label }) => (
                  <div key={key} className="space-y-1">
                    <Label htmlFor={`colour-${key}`} className="text-xs text-muted-foreground">{label}</Label>
                    {colourInput(brand.colours[key], (value) => setColour(key, value), `colour-${key}`)}
                  </div>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="space-y-1">
                    <Label htmlFor={`scope-${index}`} className="text-xs text-muted-foreground">Scope {index + 1} chart colour</Label>
                    {colourInput(brand.scopeColours[index], (value) => setScopeColour(index, value), `scope-${index}`)}
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-medium">Images</p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {IMAGE_SLOTS.map(({ slot, label, hint }) => (
                  <div key={slot} className="space-y-1 rounded-md border p-2">
                    <Label className="text-xs">{label}</Label>
                    <div className="flex h-20 items-center justify-center overflow-hidden rounded bg-muted/40">
                      {brand.images[slot] ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={brand.images[slot]} alt={label} className="h-full w-full object-contain" />
                      ) : (
                        <span className="px-2 text-center text-[10px] text-muted-foreground">Not set – a stand-in in your colours is used</span>
                      )}
                    </div>
                    <Select value={slotValue(slot)} onValueChange={(value) => setSlot(slot, value)}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">None</SelectItem>
                        {slotValue(slot) === 'saved' && <SelectItem value="saved">Saved image</SelectItem>}
                        {sources.map((source, index) => (
                          <SelectItem key={source.id} value={source.id}>{index}. {source.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-[10px] text-muted-foreground">{hint}</p>
                    {(() => {
                      const low = lowResolution(slot);
                      return (
                        low && (
                          <p className="text-[10px] text-amber-700 dark:text-amber-400">
                            Low resolution here ({low.size.width}×{low.size.height} px, about {low.dpi} dpi): may look blurry in the PDF. Use a
                            larger original photo rather than a slide or screenshot.
                          </p>
                        )
                      );
                    })()}
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 3. Save and preview */}
          <section className="flex flex-wrap gap-2 border-t pt-4">
            <Button onClick={save} disabled={busy !== null || !dirty}>
              {busy === 'save' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Save template
            </Button>
            <Button variant="outline" asChild disabled={!saved || dirty}>
              <a
                href={`/api/report?year=${year ?? ''}&format=html&mode=draft`}
                target="_blank"
                rel="noreferrer"
                aria-disabled={!saved || dirty}
                onClick={(event) => (!saved || dirty) && event.preventDefault()}
              >
                <Eye className="mr-2 h-4 w-4" />
                Preview report
              </a>
            </Button>
            {saved && (
              <Button variant="ghost" onClick={reset} disabled={busy !== null}>
                <RotateCcw className="mr-2 h-4 w-4" />
                Use built-in template
              </Button>
            )}
            {dirty && <p className="self-center text-xs text-muted-foreground">Unsaved changes – save to preview.</p>}
          </section>
        </CardContent>
      )}
    </Card>
  );
}
