import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import type { Rect } from './crop';

const folder = () => new Directory(Paths.document, 'photos');
export const photoUri = (name: string) => new File(folder(), name).uri;

export const photosFolder = folder;

/**
 * Lets the user take or choose a photo, then saves a small copy (and optionally a thumbnail).
 * Item photos are cropped square. Receipts keep their full shape and are shrunk by width so the text stays readable.
 */
export async function pickPhoto(
  source: 'camera' | 'gallery',
  opts: { square?: boolean; size?: number; thumb?: boolean } = {},
) {
  const { square = true, size = 800, thumb = true } = opts;
  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'], allowsEditing: square, aspect: square ? [1, 1] : undefined, quality: 1,
  };
  if (source === 'camera') {
    const p = await ImagePicker.requestCameraPermissionsAsync();
    if (!p.granted) throw new Error('Please allow the camera in the phone settings.');
  }
  const result = source === 'camera'
    ? await ImagePicker.launchCameraAsync(options)
    : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled) return null;
  const asset = result.assets[0];
  folder().create({ intermediates: true, idempotent: true });
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const shrink = async (limit: number, quality: number, name: string) => {
    const context = ImageManipulator.manipulate(asset.uri);
    if (square) {
      if (Math.max(asset.width, asset.height) > limit) {
        context.resize(asset.width >= asset.height ? { width: limit } : { height: limit });
      }
    } else if (asset.width > limit) {
      context.resize({ width: limit });
    }
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ compress: quality, format: SaveFormat.JPEG });
    await new File(saved.uri).move(new File(folder(), name));
    return name;
  };
  return {
    photo: await shrink(size, square ? 0.7 : 0.75, `${stamp}.jpg`),
    thumb: thumb ? await shrink(200, 0.7, `${stamp}-s.jpg`) : null,
  };
}

export function deletePhotos(...names: (string | null)[]) {
  for (const name of names) {
    if (!name) continue;
    try {
      const f = new File(folder(), name);
      if (f.exists) f.delete();
    } catch {
      // A leftover photo only uses a little space; never block the user over it.
    }
  }
}

export function photoStorage() {
  try {
    if (!folder().exists) return { count: 0, bytes: 0 };
    const files = folder().list().filter((f): f is File => f instanceof File);
    return { count: files.length, bytes: files.reduce((s, f) => s + f.size, 0) };
  } catch {
    return { count: 0, bytes: 0 };
  }
}

export interface Captured { uri: string; width: number; height: number }
export interface SavedPhoto { photo: string; thumb: string | null }

/** Takes or picks a photo with no built-in cropping. The result has its rotation applied and is at most 1600 pixels wide. */
export async function capturePhoto(source: 'camera' | 'gallery'): Promise<Captured | null> {
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: false, quality: 1 };
  if (source === 'camera') {
    const p = await ImagePicker.requestCameraPermissionsAsync();
    if (!p.granted) throw new Error('Please allow the camera in the phone settings.');
  }
  const result = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled) return null;
  const asset = result.assets[0];
  const context = ImageManipulator.manipulate(asset.uri);
  if (Math.max(asset.width, asset.height) > 1600) context.resize(asset.width >= asset.height ? { width: 1600 } : { height: 1600 });
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ compress: 0.9, format: SaveFormat.JPEG });
  return { uri: saved.uri, width: saved.width ?? image.width ?? asset.width, height: saved.height ?? image.height ?? asset.height };
}

/** Saves the chosen square as a small photo, plus a thumbnail for lists. */
export async function saveCropped(c: Captured, rect: Rect, opts: { size?: number; thumb?: boolean } = {}): Promise<SavedPhoto> {
  const { size = 800, thumb = true } = opts;
  folder().create({ intermediates: true, idempotent: true });
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const make = async (limit: number, quality: number, name: string) => {
    const context = ImageManipulator.manipulate(c.uri).crop(rect);
    if (rect.width > limit) context.resize({ width: limit });
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ compress: quality, format: SaveFormat.JPEG });
    await new File(saved.uri).move(new File(folder(), name));
    return name;
  };
  return { photo: await make(size, 0.7, `${stamp}.jpg`), thumb: thumb ? await make(200, 0.7, `${stamp}-s.jpg`) : null };
}
