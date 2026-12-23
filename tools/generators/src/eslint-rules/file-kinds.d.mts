import type { Linter } from 'eslint';
import type { ProjectMap } from './project.map.mjs';

export declare function fileKindRules(project: ProjectMap): Linter.Config[];
