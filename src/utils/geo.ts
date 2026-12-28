import crypto from 'crypto';

/**
 * Haversine straight-line distance in kilometers (rounded to 1 decimal for display, full precision available).
 * Matches Spec Section 15: "Jarak dihitung garis lurus."
 */
export function hitungJarakKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Earth radius in km
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export interface TitikRute {
  id: string;
  nama: string;
  lat: number;
  lon: number;
}

/**
 * Nearest-neighbor route builder: starts from courier (or first point), always goes to nearest unvisited point,
 * and ends at the buyer (pembeli).
 * Matches Spec Section 12: "susun rute: selalu menuju titik terdekat berikutnya, berakhir di pembeli"
 */
export function susunRuteTerdekat(
  titikJemput: TitikRute[],
  tujuanPembeli: TitikRute,
  posisiAwal?: { lat: number; lon: number }
): { urutan: TitikRute[]; jarakTotalKm: number } {
  if (titikJemput.length === 0) {
    return { urutan: [], jarakTotalKm: 0 };
  }

  const sisa = [...titikJemput];
  const urutan: TitikRute[] = [];
  let currentLat = posisiAwal ? posisiAwal.lat : tujuanPembeli.lat;
  let currentLon = posisiAwal ? posisiAwal.lon : tujuanPembeli.lon;
  let jarakTotal = 0;

  while (sisa.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;

    for (let i = 0; i < sisa.length; i++) {
      const d = hitungJarakKm(currentLat, currentLon, sisa[i].lat, sisa[i].lon);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }

    const next = sisa.splice(bestIdx, 1)[0];
    if (urutan.length > 0 || posisiAwal) {
      jarakTotal += bestDist;
    }
    urutan.push(next);
    currentLat = next.lat;
    currentLon = next.lon;
  }

  // Final leg to buyer (pembeli)
  jarakTotal += hitungJarakKm(currentLat, currentLon, tujuanPembeli.lat, tujuanPembeli.lon);

  return {
    urutan,
    jarakTotalKm: Math.round(jarakTotal * 10) / 10,
  };
}

export function generateId(prefix: string): string {
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `${prefix}-${rand}`;
}

export function sha256Hash(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}
