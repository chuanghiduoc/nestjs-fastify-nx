variable "IMAGE_REGISTRY" {
  default = "ghcr.io"
}

variable "IMAGE_NAMESPACE" {
  default = "local"
}

variable "IMAGE_TAG" {
  default = "latest"
}

target "_production" {
  context         = "."
  dockerfile      = "Dockerfile"
  no-cache-filter = ["runtime"]
}

target "app" {
  inherits = ["_production"]
  target   = "app"
  tags     = ["${IMAGE_REGISTRY}/${IMAGE_NAMESPACE}/app:${IMAGE_TAG}"]
}

target "migration" {
  inherits = ["_production"]
  target   = "migration"
  tags     = ["${IMAGE_REGISTRY}/${IMAGE_NAMESPACE}/migration:${IMAGE_TAG}"]
}

group "production" {
  targets = ["app", "migration"]
}
