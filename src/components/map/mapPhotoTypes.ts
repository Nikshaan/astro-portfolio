export const MAP_THUMB_WIDTH = 108;
export const MAP_THUMB_HEIGHT = 144;

export interface MapPhoto {
  src: string;
  srcSet: string;
  thumb2x: string;
  full: string;
  width: number;
  height: number;
  title: string;
  color: string;
}

export type MapPhotoIndex = Record<string, MapPhoto[]>;
