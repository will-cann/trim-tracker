import { describe, it, expect, vi, afterEach } from 'vitest'
import { buildT3Files, T3_COLUMN_COUNT, T3_CSV_MIME } from '../lib/t3csv'
import { parseCsv } from '../lib/csv'
import { saveTextFile } from '../lib/download'
import type { DestinationHeader, PackageRow, TransporterProfile } from '../types'

const header: DestinationHeader = {
  recipientLicense: 'DIS000104',
  invoiceNumber: '4934',
  deliveryDate: '2026-09-11',
  transferType: 'Unaffiliated Transfer',
  plannedRoute: "See Proper's separate trip plan for detailed directions.",
  paymentTermDays: '30',
}

const transporter: TransporterProfile = {
  transporterLicense: 'TRA000033',
  phone: '3146272579',
  driverName: 'Anthony "Tony" Dibello',
  driverOccupationalLicense: 'AGT001928',
  driverLicense: 'G200051004',
  vehicleMake: 'Ford',
  vehicleModel: 'T250',
  licensePlate: '76H-3KD',
  registration: 'Van 1',
}

const rows: PackageRow[] = [
  { lineId: 'a', originLicense: 'CUL000030', tag: '1A40C0300000B55000135918', productName: 'x', units: 50, grossWeightG: 25, wholesalePrice: 140 },
  { lineId: 'a', originLicense: 'CUL000030', tag: '1A40C0300000B55000135919', productName: 'x', units: 50, grossWeightG: 25, wholesalePrice: 140 },
  { lineId: 'b', originLicense: 'MAN000043', tag: '1A40C0300000B56000294260', productName: 'y', units: 4, grossWeightG: 4, wholesalePrice: 0.04 },
  { lineId: 'c', originLicense: 'MAN000043', tag: '1A40C0300000B56000294261', productName: 'z', units: 20, grossWeightG: null, wholesalePrice: null },
]

describe('buildT3Files', () => {
  const files = buildT3Files(rows, header, transporter, 'Proper-4934')

  it('emits one file per origin licence, sorted', () => {
    expect(files.map((f) => f.originLicense)).toEqual(['CUL000030', 'MAN000043'])
    expect(files[0].filename).toBe('Proper-4934_CUL000030_transfer.t3csv')
    expect(files[0].packageCount).toBe(2)
    expect(files[1].packageCount).toBe(2)
  })

  it('has the exact 3-row T3 header with 26 columns', () => {
    const lines = files[0].content.trimEnd().split('\n')
    expect(T3_COLUMN_COUNT).toBe(26)
    expect(lines[0].startsWith('destination in line.Destinations,')).toBe(true)
    expect(lines[1].startsWith('destination.RecipientId,')).toBe(true)
    expect(lines[1].endsWith(',package.GrossUnitOfWeightId')).toBe(true)
    expect(lines[2]).toContain('"Vehicle Make, Model, Or License Plate"')
    expect(lines).toHaveLength(3 + 2)
  })

  it('writes destination/transporter on row 1 only and stacks later packages with blank parent columns', () => {
    const lines = files[0].content.trimEnd().split('\n')
    expect(lines[3]).toBe(
      'DIS000104,See Proper\'s separate trip plan for detailed directions.,Unaffiliated Transfer,4934,30,' +
        '09/11/2026 12:01 AM,09/11/2026 11:59 PM,0.1102,Pounds,TRA000033,3146272579,,' +
        '"Anthony ""Tony"" Dibello","Anthony ""Tony"" Dibello",AGT001928,G200051004,,' +
        '76H-3KD,Ford,T250,76H-3KD,Van 1,1A40C0300000B55000135918,140.00,25,Grams',
    )
    // Subsequent packages leave destination/transporter/driver/vehicle blank so T3's
    // "T3 adds new rows before filling" adds package rows under the single destination.
    expect(lines[4]).toBe(',,,,,,,,,,,,,,,,,,,,,,1A40C0300000B55000135919,140.00,25,Grams')
    expect(parseCsv(files[0].content).every((r) => r.length === T3_COLUMN_COUNT)).toBe(true)
    expect(files[0].totalGrossG).toBe(50)
    expect(files[0].totalWholesale).toBe(280)
  })

  it('leaves layover checkbox and layover leg blank on every data row', () => {
    for (const file of files) {
      const parsed = parseCsv(file.content)
      const isLayoverCol = parsed[1].indexOf('transporter.IsLayover')
      const layoverLegCol = parsed[1].indexOf('transporterDetail.DriverLayoverLeg')
      expect(isLayoverCol).toBe(11)
      expect(layoverLegCol).toBe(16)
      for (const dataRow of parsed.slice(3)) {
        expect(dataRow[isLayoverCol]).toBe('')
        expect(dataRow[layoverLegCol]).toBe('')
      }
    }
  })

  it('leaves price and weight blank when unknown and omits parent columns on row 2+', () => {
    const manRows = files[1].content.trimEnd().split('\n').slice(3)
    expect(manRows[0]).toMatch(/,1A40C0300000B56000294260,0\.04,4,Grams$/)
    expect(manRows[1]).toBe(',,,,,,,,,,,,,,,,,,,,,,1A40C0300000B56000294261,,,')
  })

  it('never emits zero gross weight for tiny or zero package weights', () => {
    const tiny = buildT3Files(
      [
        { lineId: 'a', originLicense: 'MAN000043', tag: '1A40C0300000B56000294260', productName: 'y', units: 1, grossWeightG: 0.01, wholesalePrice: 1 },
        { lineId: 'b', originLicense: 'MAN000043', tag: '1A40C0300000B56000294261', productName: 'z', units: 1, grossWeightG: 0, wholesalePrice: 0 },
      ],
      header,
      transporter,
      'Proper 5718',
    )
    expect(tiny[0].filename).toBe('Proper-5718_MAN000043_transfer.t3csv')
    const parsed = parseCsv(tiny[0].content)
    const destWeightCol = parsed[1].indexOf('destination.GrossWeight')
    const destUnitCol = parsed[1].indexOf('destination.GrossUnitOfWeightId')
    const pkgWeightCol = parsed[1].indexOf('package.GrossWeight')
    const pkgUnitCol = parsed[1].indexOf('package.GrossUnitOfWeightId')
    expect(parsed[3][destWeightCol]).toBe('0.0001')
    expect(parsed[3][destUnitCol]).toBe('Pounds')
    expect(parsed[4][pkgWeightCol]).toBe('')
    expect(parsed[4][pkgUnitCol]).toBe('')
  })

  it('exports with opaque MIME type so browsers keep the .t3csv extension', () => {
    expect(T3_CSV_MIME).toBe('application/octet-stream')
    for (const file of files) {
      expect(file.filename.endsWith('.t3csv')).toBe(true)
      expect(file.filename.endsWith('.t3csv.csv')).toBe(false)
    }
  })
})

describe('saveTextFile', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('defaults to application/octet-stream so browsers do not append .csv to .t3csv', async () => {
    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      created.push(b as Blob)
      return 'blob:test'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    await saveTextFile('Proper-5718_MAN000043_transfer.t3csv', 'a,b\n')
    expect(click).toHaveBeenCalledTimes(1)
    expect(created[0]?.type).toBe('application/octet-stream')
  })
})
