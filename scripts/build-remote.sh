#!/usr/bin/env bash
set -euo pipefail

project_dir=$(cd "$(dirname "$0")/.." && pwd)
cd "$project_dir"
python_bin=${VIBE_BUILD_PYTHON:-}
if [[ -z $python_bin ]]; then
    for candidate in python3.12 python3 python3.14 python3.13 python3.11 python3.10; do
        if "$candidate" -c 'import pip, sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; then
            python_bin=$candidate
            break
        fi
    done
    if [[ -z $python_bin ]]; then
        echo "Set VIBE_BUILD_PYTHON to a Python 3.10+ interpreter with pip." >&2
        exit 1
    fi
fi
npm_cache=${VIBE_NPM_CACHE:-"$project_dir/.build/npm"}
version=$(node -p "require('./packaging/package.json').version")
bundle_dir=${VIBE_REMOTE_OUTPUT:-"$project_dir/dist/remote"}
mkdir -p "$bundle_dir" .build
stage=$(mktemp -d "$project_dir/.build/remote.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT

npm ci --prefix packaging --cache "$npm_cache" --ignore-scripts --no-audit --no-fund --prefer-offline
mkdir "$stage/bundle"
wheel_sources=()
if [[ -n ${VIBE_WHEEL_SOURCE:-} ]]; then
    wheel_sources=(--no-index --find-links "$VIBE_WHEEL_SOURCE/aarch64" --find-links "$VIBE_WHEEL_SOURCE/x86_64" --find-links "$VIBE_WHEEL_SOURCE/portable")
fi
download() {
    "$python_bin" -m pip --isolated download --no-cache-dir --disable-pip-version-check \
        ${wheel_sources[@]+"${wheel_sources[@]}"} --require-hashes --only-binary=:all: --no-deps "$@"
}
# Keep accelerated wheels for 3.12. Universal wheels cover other interpreters
# without shipping a complete native extension set for each platform and ABI.
for arch in x86_64 aarch64; do
    download --implementation cp --abi cp312 \
        --python-version 3.12 --platform "manylinux_2_28_$arch" \
        --platform "manylinux_2_17_$arch" --platform "manylinux2014_$arch" \
        --dest "$stage/$arch" -r packaging/requirements.lock
done
for minor in 10 11; do
    requirements=packaging/requirements.lock
    if [[ $minor == 10 ]]; then requirements=packaging/requirements-310.lock; fi
    download --implementation py --abi none --platform any --python-version "3.$minor" \
        --dest "$stage/portable" -r "$requirements" -r packaging/installer.lock
done

"$python_bin" scripts/assemble-remote.py "$stage" "$version"
install -m 644 remote/bootstrap.py "$stage/bootstrap.py"
(cd "$stage" && shasum -a 256 bootstrap.py server.tar.gz > SHA256SUMS)
for filename in bootstrap.py server.tar.gz SHA256SUMS; do
    mv -f "$stage/$filename" "$bundle_dir/$filename"
done
printf '%s\n' "$bundle_dir/server.tar.gz"
