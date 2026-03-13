{ pkgs }: {
  deps = [
    pkgs.nodejs_20
    pkgs.bun
    pkgs.pandoc
    pkgs.texlive.combined.scheme-full
  ];
}
