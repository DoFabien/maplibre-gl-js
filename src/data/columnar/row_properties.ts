import {columnValue, type ColumnarColumn, type ColumnarLayer} from './columnar_layer.ts';

/** The property columns of a layer in the order of their names, which is the order the properties of a feature are listed in. */
export function propertyColumns(layer: ColumnarLayer): readonly ColumnarColumn[] {
    return layer.propertyNames
        .map(name => layer.property(name))
        .filter(column => column !== undefined)
        .sort((left, right) => left.name < right.name ? -1 : 1);
}

/** The properties of a feature as a vector tile feature holds them: an object of the values the feature has. */
export function rowProperties(columns: readonly ColumnarColumn[], featureIndex: number): Record<string, string | number | boolean> {
    const properties: Record<string, string | number | boolean> = {};
    // eslint-disable-next-line @typescript-eslint/prefer-for-of -- runs for each feature a bucket or a query reads, where an indexed loop makes no iterator
    for (let i = 0; i < columns.length; i++) {
        const value = columnValue(columns[i], featureIndex);
        if (value !== undefined) properties[columns[i].name] = value;
    }
    return properties;
}
