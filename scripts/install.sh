#!/bin/sh
set -eu
if [ "$(uname -m)" != arm64 ]; then
  echo "发布包目前仅支持 Apple Silicon；Intel Mac 暂不支持，请从源码构建。" >&2
  exit 1
fi
repo=https://github.com/Pleidy/clef
destination=/Applications
if [ ! -w "$destination" ]; then
  destination="$HOME/Applications"
  mkdir -p "$destination"
  echo "/Applications 不可写，将安装到 ${destination}。"
fi
stage=$(mktemp -d "$destination/.clef-install.XXXXXX")
old_app="$destination/.Clef.app.old-$$"
installed=false
old_mode=
remove_install_dir() {
  chmod -R u+rwX "$1" 2>/dev/null || true
  rm -r "$1" 2>/dev/null || true
}
cleanup() {
  status=$?
  trap - EXIT
  if [ "$installed" = false ] && [ -e "$old_app" ] && [ ! -e "$destination/Clef.app" ]; then
    mv "$old_app" "$destination/Clef.app" || echo "恢复旧版本失败，旧包位于 $old_app" >&2
  fi
  if [ -n "$old_mode" ]; then
    if [ -d "$old_app" ]; then
      chmod "$old_mode" "$old_app" || echo "恢复旧版本权限失败：$old_app" >&2
    elif [ "$installed" = false ] && [ -d "$destination/Clef.app" ]; then
      chmod "$old_mode" "$destination/Clef.app" || echo "恢复旧版本权限失败：$destination/Clef.app" >&2
    fi
  fi
  remove_install_dir "$stage"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
release=$(curl --proto '=https' -fsSL --connect-timeout 30 --max-time 300 -o /dev/null -w '%{url_effective}' "$repo/releases/latest")
tag=${release##*/}
if ! printf '%s\n' "$tag" | /usr/bin/grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "未找到正式发布版本（需要 vX.Y.Z），请稍后重试。" >&2
  exit 1
fi
asset="Clef-$tag-macos-arm64.zip"
for file in "$asset" SHA256SUMS.txt; do
  curl --proto '=https' -fSL --connect-timeout 30 --max-time 300 "$repo/releases/download/$tag/$file" -o "$stage/$file"
done
awk -v name="$asset" '$2 == name { print }' "$stage/SHA256SUMS.txt" > "$stage/checksum"
test -s "$stage/checksum" || { echo "发布包缺少 SHA-256 校验值" >&2; exit 1; }
(cd "$stage" && shasum -a 256 -c checksum)
/usr/bin/ditto -x -k "$stage/$asset" "$stage/extracted"
/usr/bin/codesign --verify --deep --strict "$stage/extracted/Clef.app"
if pgrep -x Clef >/dev/null 2>&1; then
  echo "Clef 正在运行，请先退出 Clef 后重新安装。" >&2
  exit 1
fi
current_app="$destination/Clef.app"
if [ -e "$current_app" ]; then
  # macOS can require write access on a directory being renamed. Keep its
  # original mode for rollback and leave symlink targets alone.
  if [ -d "$current_app" ] && [ ! -L "$current_app" ] && [ ! -w "$current_app" ]; then
    original_mode=$(stat -f '%Lp' "$current_app")
    if chmod u+w "$current_app" 2>/dev/null; then old_mode=$original_mode; fi
  fi
  mv "$current_app" "$old_app"
fi
mv "$stage/extracted/Clef.app" "$destination/Clef.app"
installed=true
if [ -e "$old_app" ]; then remove_install_dir "$old_app"; fi
echo "已安装到 $destination/Clef.app。打开 Clef 后启用一个 CLI 即可。"
