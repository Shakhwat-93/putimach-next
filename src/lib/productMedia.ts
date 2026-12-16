// Centralized Product Media Normalizer & Image Resolver
// Guarantees deterministic, rock-solid image resolution across the entire storefront & admin

export const DEFAULT_PRODUCT_FALLBACK = 'https://images.unsplash.com/photo-1544816155-12df9643f363?auto=format&fit=crop&w=800&q=80';
export const MEDIA_BASE_URL = '/api/media';

/**
 * Sanitizes and validates a potential image URL.
 * Handles relative paths, whitespace, stringified JSON, media.putimach.com R2 proxying, and invalid URL formats.
 */
export function cleanImageUrl(url: unknown): string | null {
  if (!url) return null;
  if (typeof url !== 'string') return null;

  let trimmed = url.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === '""' || trimmed === "''") {
    return null;
  }

  // Handle accidental quotes wrapped around URL
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    trimmed = trimmed.slice(1, -1).trim();
  }

  if (!trimmed) return null;

  // Handle data URLs directly
  if (trimmed.startsWith('data:image/')) {
    return trimmed;
  }

  // Rewrite media.putimach.com directly to Next.js R2 Media Proxy Route
  if (/^https?:\/\/media\.putimach\.com/i.test(trimmed)) {
    const keyPath = trimmed.replace(/^https?:\/\/media\.putimach\.com\/?/i, '');
    return `/api/media/${keyPath.replace(/^\/+/, '')}`;
  }

  // If already pointing to /api/media/...
  if (trimmed.startsWith('/api/media/')) {
    return trimmed;
  }
  if (trimmed.startsWith('api/media/')) {
    return `/${trimmed}`;
  }

  // If pointing to uploads/... or /uploads/...
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('uploads/')) {
    const keyPath = trimmed.replace(/^\/?uploads\//, '');
    return `/api/media/uploads/${keyPath}`;
  }

  // If already absolute HTTP / HTTPS URL
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  // If absolute path starting with slash (e.g. /images/...)
  if (trimmed.startsWith('/')) {
    return trimmed;
  }

  // If relative path without protocol (e.g. products/sample.webp)
  const cleanPath = trimmed.replace(/^\/+/, '');
  return `/api/media/${cleanPath}`;
}

/**
 * Extracts all valid image candidates from a product in deterministic priority order.
 */
export function extractProductImages(product: any): string[] {
  if (!product) return [];

  const candidates: string[] = [];

  const addCandidate = (val: unknown) => {
    if (!val) return;

    if (typeof val === 'string') {
      const trimmed = val.trim();
      // Check if it's a stringified JSON array
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            parsed.forEach(addCandidate);
            return;
          }
        } catch {
          // not valid JSON, treat as single string
        }
      }

      // Check if it's a comma-separated list of URLs
      if (trimmed.includes(',') && (trimmed.includes('http') || trimmed.includes('media.putimach.com') || trimmed.includes('/api/media'))) {
        trimmed.split(',').forEach((part) => addCandidate(part.trim()));
        return;
      }

      const cleaned = cleanImageUrl(trimmed);
      if (cleaned) candidates.push(cleaned);
    } else if (Array.isArray(val)) {
      val.forEach(addCandidate);
    } else if (typeof val === 'object' && val !== null) {
      // If object is a color-images dictionary or has url / src / image property
      const obj = val as Record<string, unknown>;
      if (obj.url) addCandidate(obj.url);
      else if (obj.src) addCandidate(obj.src);
      else if (obj.image) addCandidate(obj.image);
      else if (obj.image_url) addCandidate(obj.image_url);
      else {
        // May be a dictionary of color galleries
        Object.values(obj).forEach(addCandidate);
      }
    }
  };

  // 1. Primary explicit image fields (Main image always top priority)
  addCandidate(product.main_image);
  addCandidate(product.mainImage);
  addCandidate(product.primary_image);
  addCandidate(product.primaryImage);
  addCandidate(product.image);
  addCandidate(product.thumbnail);
  addCandidate(product.thumbnailUrl);
  addCandidate(product.featured_image);
  addCandidate(product.cover_image);

  // 2. Explicit images arrays
  addCandidate(product.images);
  addCandidate(product.gallery);

  // 3. Nested data object (for raw Supabase rows)
  if (product.data && typeof product.data === 'object') {
    addCandidate(product.data.main_image);
    addCandidate(product.data.mainImage);
    addCandidate(product.data.image);
    addCandidate(product.data.images);
    addCandidate(product.data.gallery);
    addCandidate(product.data.primary_image);
    addCandidate(product.data.primaryImage);
  }

  // 4. Color image map & galleries
  const colorMap = product.color_images || product.colorImages || product.color_galleries || product.data?.color_images || product.data?.colorImages || product.data?.color_galleries;
  if (colorMap && typeof colorMap === 'object') {
    Object.values(colorMap).forEach(addCandidate);
  }

  // 5. Variant images
  const variants = product.variants || product.data?.variants;
  if (Array.isArray(variants)) {
    variants.forEach((v) => {
      if (v) {
        addCandidate(v.image_url);
        addCandidate(v.image);
        addCandidate(v.imageUrl);
      }
    });
  }

  // Deduplicate preserving order
  const unique = Array.from(new Set(candidates));
  return unique;
}

/**
 * Resolves the single best primary image for a product with fallback.
 */
export function resolveProductPrimaryImage(product: any, fallback = DEFAULT_PRODUCT_FALLBACK): string {
  const images = extractProductImages(product);
  return images.length > 0 ? images[0] : fallback;
}

/**
 * Normalizes any raw product from Supabase / API into a consistent shape with multi-color galleries.
 */
export function normalizeProduct(raw: any): any {
  if (!raw) return null;

  // Unpack if wrapped in a data column
  const base = {
    id: raw.id,
    created_at: raw.created_at,
    slug: raw.slug || raw.data?.slug || (typeof raw.id === 'string' ? raw.id : `product-${raw.id}`),
    ...(raw.data || {}),
    ...raw,
  };

  // Normalize color_images into multi-image arrays: Record<string, string[]>
  const rawColorImages = base.color_images || base.colorImages || base.color_galleries || base.colorGalleries || {};
  const normalizedColorGalleries: Record<string, string[]> = {};
  const singleColorMap: Record<string, string> = {};

  const hasExplicitColorGalleries = typeof rawColorImages === 'object' && rawColorImages !== null && Object.keys(rawColorImages).length > 0;

  if (hasExplicitColorGalleries) {
    Object.entries(rawColorImages).forEach(([colorName, val]) => {
      if (!colorName) return;
      const cleanColorName = colorName.trim();
      const list: string[] = [];

      if (Array.isArray(val)) {
        val.forEach((item) => {
          const cleaned = cleanImageUrl(item);
          if (cleaned && !list.includes(cleaned)) list.push(cleaned);
        });
      } else if (typeof val === 'string') {
        const cleaned = cleanImageUrl(val);
        if (cleaned) list.push(cleaned);
      }

      normalizedColorGalleries[cleanColorName] = list;
      if (list.length > 0) {
        singleColorMap[cleanColorName] = list[0];
      }
    });
  } else {
    // Only fall back to harvesting variants if product has zero explicit color_images
    const variants = base.variants || base.data?.variants;
    if (Array.isArray(variants)) {
      variants.forEach((v) => {
        if (v?.color && (v.image_url || v.image)) {
          const cName = String(v.color).trim();
          const cleaned = cleanImageUrl(v.image_url || v.image);
          if (cleaned) {
            if (!normalizedColorGalleries[cName]) {
              normalizedColorGalleries[cName] = [];
            }
            if (!normalizedColorGalleries[cName].includes(cleaned)) {
              normalizedColorGalleries[cName].push(cleaned);
            }
            if (!singleColorMap[cName]) {
              singleColorMap[cName] = cleaned;
            }
          }
        }
      });
    }
  }

  // Normalize sizes
  let sizes: string[] = [];
  if (Array.isArray(base.sizes)) {
    sizes = base.sizes.filter(Boolean).map(String);
  } else if (typeof base.sizes === 'string') {
    sizes = base.sizes.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (sizes.length === 0) sizes = ['Free Size'];

  // Normalize colors
  let colors: string[] = [];
  if (Array.isArray(base.colors)) {
    colors = base.colors.filter(Boolean).map(String);
  } else if (typeof base.colors === 'string') {
    colors = base.colors.split(',').map((c) => c.trim()).filter(Boolean);
  }
  const colorKeys = Object.keys(normalizedColorGalleries);
  colors = Array.from(new Set([...colors, ...colorKeys])).filter(Boolean);

  // Dedicated Primary Image & All Guaranteed Images
  const explicitPrimary = cleanImageUrl(base.main_image) || cleanImageUrl(base.mainImage) || cleanImageUrl(base.primary_image) || cleanImageUrl(base.image);
  const allActiveColorImages = Object.values(normalizedColorGalleries).flat().filter(Boolean);
  const rawBaseImages = Array.isArray(base.images) ? base.images.map(cleanImageUrl).filter(Boolean) : [];
  
  const primaryImage = explicitPrimary || allActiveColorImages[0] || rawBaseImages[0] || DEFAULT_PRODUCT_FALLBACK;
  const guaranteedImages = Array.from(new Set([primaryImage, ...allActiveColorImages, ...rawBaseImages].filter(Boolean)));

  const price = Number(base.price) || 0;
  const originalPrice = base.original_price || base.originalPrice ? Number(base.original_price || base.originalPrice) : null;

  // Authoritative operational stock calculation
  const variantsList = Array.isArray(base.variants) ? base.variants : [];
  const hasVariants = variantsList.length > 0;
  const variantStockTotal = hasVariants 
    ? variantsList.reduce((sum: number, v: any) => sum + (v?.in_stock === false ? 0 : Math.max(0, Number(v?.stock) || 0)), 0)
    : null;

  let rawStock = 50;
  if (base.stock !== undefined && base.stock !== null) {
    rawStock = Number(base.stock);
  } else if (base.inventory?.current_stock !== undefined) {
    rawStock = Number(base.inventory.current_stock);
  }

  const effectiveStock = variantStockTotal !== null ? variantStockTotal : rawStock;
  const isAvailable = effectiveStock > 0 && base.status !== 'draft' && base.status !== 'archived';

  return {
    ...base,
    id: base.id,
    slug: base.slug,
    name: base.name || 'Untitled Product',
    price,
    original_price: originalPrice,
    originalPrice,
    main_image: primaryImage,
    mainImage: primaryImage,
    primary_image: primaryImage,
    image: primaryImage,
    images: guaranteedImages,
    color_images: normalizedColorGalleries,
    color_images_map: singleColorMap,
    colorImages: normalizedColorGalleries,
    color_galleries: normalizedColorGalleries,
    sizes,
    colors,
    stock: effectiveStock,
    in_stock: isAvailable,
    inStock: isAvailable,
    description: base.description || base.long_description || base.longDescription || '',
    long_description: base.description || base.long_description || base.longDescription || '',
    longDescription: base.description || base.long_description || base.longDescription || '',
    features: parseProductFeatures(base.features),
    show_size_chart: base.show_size_chart !== undefined ? Boolean(base.show_size_chart) : (base.has_size_chart !== undefined ? Boolean(base.has_size_chart) : undefined),
    has_size_chart: base.has_size_chart !== undefined ? Boolean(base.has_size_chart) : (base.show_size_chart !== undefined ? Boolean(base.show_size_chart) : undefined),
    size_chart_image: base.size_chart_image || base.size_guide?.image_url || null,
  };
}

/**
 * Check if a single variant object is available for purchase
 */
export function isVariantAvailable(variant: any): boolean {
  if (!variant) return false;
  if (variant.in_stock === false) return false;
  return (Number(variant.stock) || 0) > 0;
}

/**
 * Find the matching variant object for a given (color, size) pair
 */
export function findVariant(product: any, color?: string | null, size?: string | null): any | null {
  if (!product || !Array.isArray(product.variants) || product.variants.length === 0) return null;
  const targetColor = color ? String(color).trim().toLowerCase() : '';
  const targetSize = size ? String(size).trim().toLowerCase() : '';

  return (
    product.variants.find((v: any) => {
      const vColor = v?.color ? String(v.color).trim().toLowerCase() : '';
      const vSize = v?.size ? String(v.size).trim().toLowerCase() : '';
      const sizeMatch = !targetSize || !vSize || vSize === targetSize;
      const colorMatch = !targetColor || targetColor === 'none' || !vColor || vColor === targetColor;
      return sizeMatch && colorMatch;
    }) || null
  );
}

/**
 * Check if a specific (color, size) combination is in stock.
 * Falls back cleanly to product-level stock when no variant matrix exists.
 */
export function isColorSizeInStock(product: any, color?: string | null, size?: string | null): boolean {
  if (!product) return false;
  if (product.status === 'draft' || product.status === 'archived') return false;

  const variants = Array.isArray(product.variants) ? product.variants : [];
  if (variants.length === 0) {
    return isProductInStock(product);
  }

  const matched = findVariant(product, color, size);
  if (matched) {
    return isVariantAvailable(matched);
  }

  // If variants exist for this product but this exact (color, size) row isn't found,
  // check if the product has any variant matching either color or size to avoid false positives
  const targetColor = color ? String(color).trim().toLowerCase() : '';
  const targetSize = size ? String(size).trim().toLowerCase() : '';
  if (targetColor && targetSize) {
    return false;
  }

  return variants.some(isVariantAvailable);
}

/**
 * Returns true if ALL sizes of a given color are out of stock
 */
export function isColorCompletelyOutOfStock(product: any, color: string): boolean {
  if (!product || !color) return false;
  if (product.status === 'draft' || product.status === 'archived') return true;

  const variants = Array.isArray(product.variants) ? product.variants : [];
  if (variants.length === 0) {
    return !isProductInStock(product);
  }

  const targetColor = String(color).trim().toLowerCase();
  const colorVariants = variants.filter(
    (v: any) => v?.color && String(v.color).trim().toLowerCase() === targetColor
  );

  if (colorVariants.length === 0) {
    return !isProductInStock(product);
  }

  return !colorVariants.some(isVariantAvailable);
}

/**
 * Returns the list of colors where a given size is currently in stock
 */
export function getAvailableColorsForSize(product: any, size?: string | null): string[] {
  if (!product || !size || !Array.isArray(product.colors)) return [];
  return product.colors.filter((col: string) => isColorSizeInStock(product, col, size));
}

/**
 * Finds the first in-stock (color, size) combination for safe initial selection & Quick Add
 */
export function getFirstAvailableVariant(product: any): {
  color: string | null;
  size: string | null;
  variant: any | null;
} {
  if (!product) return { color: null, size: null, variant: null };

  const colors: string[] = Array.isArray(product.colors) ? product.colors : [];
  const sizes: string[] = Array.isArray(product.sizes) ? product.sizes : [];
  const variants: any[] = Array.isArray(product.variants) ? product.variants : [];

  if (variants.length > 0) {
    // Respect visual order of colors & sizes
    if (colors.length > 0 && sizes.length > 0) {
      for (const col of colors) {
        for (const sz of sizes) {
          const v = findVariant(product, col, sz);
          if (v && isVariantAvailable(v)) {
            return { color: col, size: sz, variant: v };
          }
        }
      }
    }

    // Fallback: any available variant in the array
    const firstAvail = variants.find(isVariantAvailable);
    if (firstAvail) {
      return {
        color: firstAvail.color || colors[0] || null,
        size: firstAvail.size || sizes[0] || null,
        variant: firstAvail,
      };
    }
  }

  return {
    color: colors[0] || null,
    size: sizes[0] || null,
    variant: null,
  };
}

/**
 * Universal Single-Source-Of-Truth Stock Status Checker
 */
export function isProductInStock(product: any, selectedVariant?: any): boolean {
  if (!product) return false;
  if (product.status === 'draft' || product.status === 'archived') return false;

  // 1. If a specific variant is selected
  if (selectedVariant) {
    return isVariantAvailable(selectedVariant);
  }

  // 2. If product has variants, variants are the authoritative source of truth
  if (Array.isArray(product.variants) && product.variants.length > 0) {
    return product.variants.some(isVariantAvailable);
  }

  // 3. Check inventory if attached
  if (product.inventory && product.inventory.current_stock !== undefined) {
    return Number(product.inventory.current_stock) > 0;
  }

  // 4. Check product stock field
  if (product.stock !== undefined && product.stock !== null) {
    return Number(product.stock) > 0;
  }

  // 5. Fallback to boolean in_stock
  return product.in_stock !== false && product.inStock !== false;
}

/**
 * Universal Product Features Normalizer
 * Accurately parses features from array, legacy bullet-separated strings (*, •, \n, ;),
 * or comma-separated strings into a clean, structured string array.
 */
export function parseProductFeatures(raw: unknown): string[] {
  if (!raw) return [];

  let rawList: unknown[] = [];

  if (Array.isArray(raw)) {
    rawList = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];

    // Attempt JSON parse if it looks like an array
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          rawList = parsed;
        } else {
          rawList = [trimmed];
        }
      } catch {
        rawList = [trimmed];
      }
    } else {
      rawList = [trimmed];
    }
  } else {
    return [];
  }

  const result: string[] = [];

  for (const item of rawList) {
    if (typeof item !== 'string') {
      if (item && typeof item === 'object' && 'feature' in (item as any)) {
        const fStr = String((item as any).feature || '').trim();
        if (fStr) result.push(fStr);
      }
      continue;
    }

    const str = item.trim();
    if (!str) continue;

    // Split on bullet markers (*, •, newlines, semicolons) if present
    if (str.includes('*') || str.includes('•') || str.includes('\n') || str.includes('\r') || str.includes(';')) {
      const parts = str.split(/[*•\r\n;]+/);
      for (const p of parts) {
        const cleaned = p.replace(/^(\d+[\.\)]\s*|[-*•✓·\s]+)/, '').trim();
        if (cleaned) {
          result.push(cleaned);
        }
      }
    } else if (str.includes(',')) {
      // If it doesn't have asterisks or newlines, but contains commas
      const parts = str.split(',');
      for (const p of parts) {
        const cleaned = p.replace(/^(\d+[\.\)]\s*|[-*•✓·\s]+)/, '').trim();
        if (cleaned) {
          result.push(cleaned);
        }
      }
    } else {
      const cleaned = str.replace(/^(\d+[\.\)]\s*|[-*•✓·\s]+)/, '').trim();
      if (cleaned) {
        result.push(cleaned);
      }
    }
  }

  return result;
}