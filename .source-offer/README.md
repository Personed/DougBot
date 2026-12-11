# The commit's export for the source offer

Before an image's build, put the commit here so the image can offer its own source
([docs/adr/doug-0125-source-offer.md](../docs/adr/doug-0125-source-offer.md)):

    git archive --format=tar --output=.source-offer/commit.tar HEAD
    docker build --build-arg DOUG_COMMIT=$(git rev-parse HEAD) .

`deploy/publish-image.sh` does both. Everything here but this file is ignored by git. The folder stays in the
repository because the Dockerfile copies it.
