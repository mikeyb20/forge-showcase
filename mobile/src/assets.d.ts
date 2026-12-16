// Metro resolves image imports to an asset id that <Image source> accepts.
declare module '*.png' {
  const asset: number;
  export default asset;
}
declare module '*.ttf' {
  const value: number;
  export default value;
}
declare module '*.otf' {
  const value: number;
  export default value;
}
