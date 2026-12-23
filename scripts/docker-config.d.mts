import type { RequestOptions } from 'node:http'
import type { DockerProxyConfiguration } from '../packages/protocol/src/dockerProxy'

export function dockerProxyConfiguration(
  input: unknown,
  previous?: Record<string, unknown>,
): Record<string, unknown>

export function readDockerProxy(directory: string): DockerProxyConfiguration

export function dockerProxyStatus(
  directory: string,
  endpoint: string | RequestOptions,
): Promise<DockerProxyConfiguration>

export function selectDockerProxy(
  directory: string,
  endpoint: string | RequestOptions,
  name: unknown,
): Promise<void>

export function writeDockerJson(file: string, value: unknown): void
