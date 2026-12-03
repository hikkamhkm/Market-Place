import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import marketHero from '../../../packages/shared/assets/market-hero.jpg';
import productAtlas from '../assets/market-products.jpg';

const photoCells = new Map([
  ['samba rice', 0], ['red lentils', 1], ['coconut milk', 2],
  ['fresh tomatoes', 3], ['ceylon tea', 4], ['brown sugar', 5],
  ['farm eggs', 6], ['bread flour', 7], ['green chillies', 8],
]);

export function MarketPhoto({ wide }: { wide: boolean }) {
  return <Image source={marketHero} accessible={false} resizeMode="cover"
    style={[styles.hero, wide && styles.heroWide]} />;
}

export function ProductPhoto({ name }: { name: string }) {
  const cell = photoCells.get(name.trim().toLowerCase());
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  if (cell === undefined) return null;

  const size = Math.max(frame.width, frame.height);
  return <View style={styles.frame} onLayout={({ nativeEvent: { layout: { width, height } } }) => setFrame({ width, height })}>
    {size > 0 && <Image source={productAtlas} accessible={false} resizeMode="stretch" style={{
      position: 'absolute', width: size * 3, height: size * 3,
      left: (frame.width - size) / 2 - (cell % 3) * size,
      top: (frame.height - size) / 2 - Math.floor(cell / 3) * size,
    }} />}
  </View>;
}

const styles = StyleSheet.create({
  hero: { width: '100%', height: 138 },
  heroWide: { width: '49%', minHeight: 278, height: '100%' },
  frame: { position: 'relative', aspectRatio: 1.58, overflow: 'hidden', backgroundColor: '#efe9d9' },
});
