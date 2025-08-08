/** @jsx jsx */
/**
 * Spectral Plot Widget for ArcGIS Experience Builder
 * 
 * OVERVIEW:
 * This widget allows extracting spectral signatures from NASA EMIT hyperspectral imagery and USGS spectral library
 * and information about the detected minerals on user clicked locations on the map.
 * 
 * WORKFLOW:
 * 1. User clicks on a location in the Experience Builder map
 * 2. Widget queries multiple remote sensing services:
 *    - NASA EMIT L2a reflectance image service(285 spectral bands)
 *    - Group 1 & Group 2 mineral identification image services
 *    - Spectral abundance estimates for 10 EMIT minerals
 *    - USGS spectral library reference spectra
 *    - Diagnostic absorption feature database
 *
 * 3. Creates dual-subplot visualization:
 *    - Top: Original reflectance spectra comparison
 *    - Bottom: Continuum-removed spectra highlighting absorption features
 * 4. Displays mineral abundance bar chart
 * 
 * KEY FEATURES:
 * - Real-time spectral analysis from satellite imagery
 * - Mineral identification maps
 * - Continuum removal for absorption feature analysis
 * - Interactive Plotly.js visualizations with download capability
 * - Integration with USGS spectral library for reference comparison
 * - Diagnostic absorption feature visualization
 * - Normalization toggle for reflectance data
 * 
 *
 * TECHNICAL COMPONENTS:
 * - ArcGIS ImageServer integration for hyperspectral data access
 * - Hosted Table service integration for spectral library and diagnostic features
 * - Advanced spectral processing algorithms (interpolation, continuum removal)
 * - React component architecture with state management
 * - Plotly.js built-in download functionality for image export
 */
// ArcGIS Experience Builder imports for widgets and typing
import { React, jsx, type AllWidgetProps, type ImmutableObject } from 'jimu-core'
// Map component imports for integrating with ArcGIS maps
import { JimuMapViewComponent, type JimuMapView } from 'jimu-arcgis'
// Utility for getting object keys
import keys from 'lodash-es/keys'
// Plotly.js for creating interactive charts/plots
import Plot from 'react-plotly.js'
import './css/style.css'
// Configuration file containing service URLs and wavelength data
import * as widgetConfig from '../../config.json'
export default class Widget extends React.PureComponent<AllWidgetProps<IMConfig>, any> {
  plotRef: React.RefObject<HTMLDivElement>
  resizeObserver: ResizeObserver
  resizeTimeout: NodeJS.Timeout | null = null
  constructor(props: AllWidgetProps<IMConfig>) {
    super(props)
    this.plotRef = React.createRef()
    this.state = {
      clickedCoordinates: null,
      hyperspectralValues: null,
      group1Mineral: null,
      group2Mineral: null,
      group1SpectralData: null,
      group2SpectralData: null,
      group1Features: null,
      group2Features: null,
      abundanceValues: null,
      sceneConsistencyMessage: null,
      sceneSubstring: null, // Store scene substring for filename generation
      loading: false,
      error: null,
      plotlyLoaded: false,
      plotData: null,
      originalPlotData: null, // Store original data for toggle functionality
      isNormalized: false, // Track normalization state
      containerDimensions: { width: 800, height: 600 } // Track container size
    }
  }
  /**
   * Sets up map click event handlers when the map view becomes available
   * This function is called when the map component is ready
   */
  onActiveViewChange = () => {
    if (this.state.jimuMapView) {
      // Remove any existing click handlers to prevent duplicate listeners
      this.state.jimuMapView.view.removeHandles('click')
      // Add click event listener to capture user clicks on the map
      this.state.jimuMapView.view.on('click', (event) => {
        // Get the geographic coordinates of the click point
        const point = event.mapPoint
        // Reset state and show loading indicator
        this.setState({
          clickedCoordinates: {
            longitude: point.longitude,
            latitude: point.latitude
          },
          // Clear previous results
          hyperspectralValues: null,
          group1Mineral: null,
          group2Mineral: null,
          group1SpectralData: null,
          group2SpectralData: null,
          group1Features: null,
          group2Features: null,
          sceneConsistencyMessage: null,
          loading: true,
          error: null,
          plotData: null,
          originalPlotData: null, // Clear original data
          isNormalized: false // Reset normalization state
        }, () => {
          // After state update, fetch data for this location
          this.queryAllServices(point)
        })
        console.log('Map clicked at:', point.longitude, point.latitude)
      })
    }
  }
  /**
   * Main function that queries multiple image and table services for a clicked location
   * This orchestrates the entire data retrieval workflow:
   * 1. Gets reflectance data from EMIT L2a reflectance image service
   * 2. Gets identified mineral data from EMIT l2b MinID image services (Group 1 & Group 2)
   * 3. Looks up reference spectra from USGS spectral library for identified minerals
   * 4. Gets diagnostic absorption features for the identified minerals
   * 5. Gets spectral abundance estimates for 10 EMIT minerals Abundance images service
   */
  queryAllServices = async (point: any) => {
    try {
      console.log('Starting service queries for point:', point.longitude, point.latitude)
      console.log('Service URLs:', {
        hyperspectralUrl: (widgetConfig as any).hyperspectralUrl,
        group1Url: (widgetConfig as any).group1Url,
        group2Url: (widgetConfig as any).group2Url,
        abundanceUrl: (widgetConfig as any).abundanceUrl
      })
      // Check if all required URLs are configured
      const requiredUrls = ['hyperspectralUrl', 'group1Url', 'group2Url', 'abundanceUrl']
      const missingUrls = requiredUrls.filter(urlKey => !(widgetConfig as any)[urlKey])
      if (missingUrls.length > 0) {
        throw new Error(`Missing required service URLs: ${missingUrls.join(', ')}. Please configure these in the widget settings.`)
      }
      // Standard parameters for all ArcGIS ImageServer identify requests
      const params = {
        geometry: JSON.stringify(point.toJSON()), // Location to query
        geometryType: 'esriGeometryPoint',
        f: 'json', // Return format
        // Mosaic rule: selects the image with lowest sun zenith angle (best illumination)
        mosaicRule: JSON.stringify({ ascending: true, mosaicMethod: 'esriMosaicAttribute', mosaicOperation: 'MT_FIRST', sortField: 'ToSunZenith', sortValue: '' }),
        // Pixel size for the query (spatial resolution)
        // TODO: Test if it would be faster to use a different projection system here: wgs84, the native projection system of the source files)
        pixelSize: JSON.stringify({ spatialReference: { latestWkid: 3857, wkid: 102100 }, x: 60.36104804649165, y: 60.36104804649166 }),
        returnGeometry: 'false',
        returnCatalogItems: 'false',
        returnPixelValues: 'true', // We want the actual pixel values
        maxItemCount: '1',
        processAsMultidimensional: 'false'
      }
      // Query 1: Get hyperspectral reflectance data (285 bands from NASA EMIT)
      console.log('Querying hyperspectral service...')
      const hyperspectralResponse = await fetch(`${(widgetConfig as any).hyperspectralUrl}/identify?${new URLSearchParams(params)}`)
      if (!hyperspectralResponse.ok) {
        throw new Error(`Hyperspectral service failed: ${hyperspectralResponse.status} ${hyperspectralResponse.statusText}`)
      }
      const hyperspectralText = await hyperspectralResponse.text()
      let hyperspectralData
      try {
        hyperspectralData = JSON.parse(hyperspectralText)
      } catch (parseError) {
        console.error('Hyperspectral service returned non-JSON response:', hyperspectralText.substring(0, 200))
        throw new Error(`Hyperspectral service returned invalid JSON. Response: ${hyperspectralText.substring(0, 100)}...`)
      }
      const hyperspectralValues = hyperspectralData.value
        ? hyperspectralData.value.split(',').map((val: string) => parseFloat(val.trim()))
        : null
      // Query 2: Get Tetracorder Group 1 mineral identification
      console.log('Querying Group 1 service...')
      const group1Response = await fetch(`${(widgetConfig as any).group1Url}/identify?${new URLSearchParams(params)}`)
      if (!group1Response.ok) {
        throw new Error(`Group 1 service failed: ${group1Response.status} ${group1Response.statusText}`)
      }
      const group1Text = await group1Response.text()
      let group1Data
      try {
        group1Data = JSON.parse(group1Text)
      } catch (parseError) {
        console.error('Group 1 service returned non-JSON response:', group1Text.substring(0, 200))
        throw new Error(`Group 1 service returned invalid JSON. Response: ${group1Text.substring(0, 100)}...`)
      }
      let group1Mineral = null
      let group1SpectralData = null
      let group1Features = null
      if (group1Data.value) {
        // The value is an index that corresponds to a mineral in EMIT L2b lookup table
        const pixelValue = parseInt(group1Data.value, 10)
        // Get reference spectrum from USGS library for this mineral
        group1SpectralData = await this.getSpectralData((widgetConfig as any).spectralTableUrl, pixelValue, 1)
        // Get the mineral name (filename) from the spectral table : e.g. group.1um/organic_green_plastic_tarp_1um
        group1Mineral = await this.getSpectralFileName((widgetConfig as any).spectralTableUrl, pixelValue, 1)
        // Get wavelength values of diagnostic absorption shoulders for spectral analysis
        group1Features = await this.getDiagnosticFeatures((widgetConfig as any).featuresTableUrl, group1Mineral, 'group 1')
      }
      // Query 3: Get Tetracorder Group 2 mineral identification
      console.log('Querying Group 2 service...')
      const group2Response = await fetch(`${(widgetConfig as any).group2Url}/identify?${new URLSearchParams(params)}`)
      if (!group2Response.ok) {
        throw new Error(`Group 2 service failed: ${group2Response.status} ${group2Response.statusText}`)
      }
      const group2Text = await group2Response.text()
      let group2Data
      try {
        group2Data = JSON.parse(group2Text)
      } catch (parseError) {
        console.error('Group 2 service returned non-JSON response:', group2Text.substring(0, 200))
        throw new Error(`Group 2 service returned invalid JSON. Response: ${group2Text.substring(0, 100)}...`)
      }
      let group2Mineral = null
      let group2SpectralData = null
      let group2Features = null
      if (group2Data.value) {
        const pixelValue = parseInt(group2Data.value, 10)
        group2SpectralData = await this.getSpectralData((widgetConfig as any).spectralTableUrl, pixelValue, 2)
        group2Mineral = await this.getSpectralFileName((widgetConfig as any).spectralTableUrl, pixelValue, 2)
        group2Features = await this.getDiagnosticFeatures((widgetConfig as any).featuresTableUrl, group2Mineral, 'group 2')
      }
      // Query 4: Get Tetracorder spectral abundance estimate of 10 EMIT minerals
      console.log('Querying Abundance service...')
      const abundanceResponse = await fetch(`${(widgetConfig as any).abundanceUrl}/identify?${new URLSearchParams(params)}`)
      if (!abundanceResponse.ok) {
        throw new Error(`Abundance service failed: ${abundanceResponse.status} ${abundanceResponse.statusText}`)
      }
      const abundanceText = await abundanceResponse.text()
      let abundanceData
      try {
        abundanceData = JSON.parse(abundanceText)
      } catch (parseError) {
        console.error('Abundance service returned non-JSON response:', abundanceText.substring(0, 200))
        throw new Error(`Abundance service returned invalid JSON. Response: ${abundanceText.substring(0, 100)}...`)
      }
      const abundanceValues = abundanceData.value !== 'NoData'
        ? abundanceData.value.split(',').map((val: string) => parseFloat(val.trim()))
        : null
      console.log('Abundance data processed:', {
        rawValue: abundanceData.value,
        isNoData: abundanceData.value === 'NoData',
        abundanceValues,
        length: abundanceValues ? abundanceValues.length : 0
      })
      // Get scene names from each service using the same location and mosaic rule as pixel value queries
      console.log('Querying scene names from the same images that provided pixel values...')
      const hyperspectralName = await this.getSceneName((widgetConfig as any).hyperspectralUrl, point)
      const group1Name = await this.getSceneName((widgetConfig as any).group1Url, point)
      const group2Name = await this.getSceneName((widgetConfig as any).group2Url, point)
      const abundanceName = await this.getSceneName((widgetConfig as any).abundanceUrl, point)
      // Compare scene names from the 4 image services (characters 14-44)
      const serviceNames = {
        'L2A Reflectance': hyperspectralName,
        'L2B MinID G1': group1Name,
        'L2B MinID G2': group2Name,
        Abundance: abundanceName
      }
      // Filter out null values and extract characters 14-44 for comparison
      const validNames = Object.values(serviceNames).filter(name => name !== null)
      const comparedSubstrings = validNames.map(name => {
        // Extract characters 14-44 (index 13 to 43)
        return name.length > 13 ? name.substring(13, 44) : name
      })
      const uniqueSubstrings = [...new Set(comparedSubstrings)]
      console.log('Scene name comparison:', {
        serviceNames,
        validNames,
        comparedSubstrings,
        uniqueSubstrings,
        totalServicesChecked: Object.keys(serviceNames).length,
        servicesWithValidNames: validNames.length
      })
      let sceneConsistencyMessage = ''
      let sceneSubstring = null // Store the scene substring for filename generation
      if (validNames.length === 0) {
        sceneConsistencyMessage = 'No scene names returned from image services'
      } else if (uniqueSubstrings.length === 1) {
        const returnedServicesCount = validNames.length
        const totalServicesCount = Object.keys(serviceNames).length
        sceneSubstring = uniqueSubstrings[0] // Store for later use
        if (returnedServicesCount === totalServicesCount) {
          sceneConsistencyMessage = `EMIT Scene: ${sceneSubstring}`
        } else {
          const serviceDetails = Object.entries(serviceNames)
            .filter(([_, name]) => name !== null)
            .map(([service, name]) => `${service}: ${name}`)
            .join(', ')
          sceneConsistencyMessage = `Warning: ${returnedServicesCount} of ${totalServicesCount} image services returned the same scene: ${sceneSubstring} (${serviceDetails})`
        }
      } else {
        const serviceDetails = Object.entries(serviceNames)
          .filter(([_, name]) => name !== null)
          .map(([service, name]) => {
            const substring = name.length > 13 ? name.substring(13, 44) : name
            return `${service}: ${substring}`
          })
          .join(', ')
        sceneConsistencyMessage = `Different scenes returned (chars 14-44): ${serviceDetails}`
      }
      // Update component state with all retrieved data
      this.setState({
        hyperspectralValues,
        group1Mineral,
        group2Mineral,
        group1SpectralData,
        group2SpectralData,
        group1Features,
        group2Features,
        abundanceValues,
        sceneConsistencyMessage,
        sceneSubstring, // Add scene substring for filename generation
        loading: false
      }, () => {
        // After state update, generate the plots
        this.plotSpectralData()
      })
    } catch (err) {
      // Handle any network or parsing errors
      this.setState({
        error: 'Failed to fetch data: ' + (err instanceof Error ? err.message : String(err)),
        loading: false
      })
    }
  }
  /**
   * Retrieves scene name from the same image that provided the pixel value
   * Uses the same mosaic rule and location to ensure consistency
   * @param serviceUrl - URL of the image service
   * @param point - Geographic point to query
   * @returns Scene name from the same image that provided the pixel value
   */
  getSceneName = async (serviceUrl: string, point: any) => {
    try {
      // Use the same parameters as the pixel value query to ensure we get the same image
      const params = {
        geometry: JSON.stringify(point.toJSON()),
        geometryType: 'esriGeometryPoint',
        f: 'json',
        // Same mosaic rule: selects the image with lowest sun zenith angle 
        mosaicRule: JSON.stringify({
          ascending: true,
          mosaicMethod: 'esriMosaicAttribute',
          mosaicOperation: 'MT_FIRST',
          sortField: 'ToSunZenith',
          sortValue: ''
        }),
        pixelSize: JSON.stringify({
          spatialReference: { latestWkid: 3857, wkid: 102100 },
          x: 60.36104804649165,
          y: 60.36104804649166
        }),
        returnGeometry: 'false',
        returnCatalogItems: 'true', // We need catalog items to get scene info
        returnPixelValues: 'false', // We don't need pixel values this time, just scene info
        maxItemCount: '1',
        processAsMultidimensional: 'false'
      }
      const identifyUrl = `${serviceUrl}/identify?${new URLSearchParams(params)}`
      const response = await fetch(identifyUrl)
      if (!response.ok) {
        console.log(`Scene name query failed for ${serviceUrl}: ${response.status}`)
        return null
      }
      const data = await response.json()
      // Check if we have catalog items (which contain scene metadata)
      if (data && data.catalogItems && data.catalogItems.features && data.catalogItems.features.length > 0) {
        const catalogItem = data.catalogItems.features[0]
        // Look for common scene name fields in the catalog item attributes
        const sceneNameFields = ['SCENE_ID', 'SceneName', 'Name', 'GRANULE_ID', 'GRANULEID', 'SCENE', 'ID', 'name']
        for (const field of sceneNameFields) {
          if (catalogItem.attributes && catalogItem.attributes[field]) {
            console.log(`Found scene name in ${field}: ${catalogItem.attributes[field]} for ${serviceUrl}`)
            return catalogItem.attributes[field]
          }
        }
        console.log(`Scene name fields not found in catalog item for ${serviceUrl}. Available fields:`,
          catalogItem.attributes ? Object.keys(catalogItem.attributes) : 'No attributes')
        // Log all available attributes for debugging
        if (catalogItem.attributes) {
          console.log(`All attributes for ${serviceUrl}:`, catalogItem.attributes)
        }
      } else {
        console.log(`No catalog items found for ${serviceUrl}. Response structure:`, {
          hasCatalogItems: !!data.catalogItems,
          catalogItemsType: typeof data.catalogItems,
          catalogItemsLength: data.catalogItems?.features?.length || 0
        })
      }
      // Fallback: try to get scene info from the main response properties
      if (data && data.properties) {
        const sceneNameFields = ['SCENE_ID', 'SceneName', 'Name', 'GRANULE_ID', 'GRANULEID', 'SCENE', 'ID', 'name']
        for (const field of sceneNameFields) {
          if (data.properties[field]) {
            console.log(`Found scene name in response properties.${field}: ${data.properties[field]}`)
            return data.properties[field]
          }
        }
      }
      console.log(`No scene name found for ${serviceUrl}`)
      return null
    } catch (error) {
      console.error(`Error fetching scene name for ${serviceUrl}:`, error)
      return null
    }
  }
  /**
   * Retrieves spectral reflectance data from the USGS spectral library
   * @param tableUrl - URL of the feature service containing spectral data
   * @param pixelValue - Index value from the EMIT l2b lookup table
   * @param groupId - Group identifier (1 or 2)
   * @returns Array of wavelength/reflectance pairs or null if not found
   */
  getSpectralData = async (tableUrl: string, pixelValue: number, groupId: number) => {
    const queryParams = {
      where: `Index_ = ${pixelValue} and Group_ = ${groupId}`,
      outFields: 'Wavelength,Reflectance',
      returnGeometry: 'false',
      f: 'json'
    }
    const queryResponse = await fetch(`${tableUrl}/query?${new URLSearchParams(queryParams)}`)
    const queryData = await queryResponse.json()
    if (!queryData.features || queryData.features.length === 0) {
      return null
    }
    return queryData.features.map((record) => ({
      wavelength: record.attributes.Wavelength,
      reflectance: record.attributes.Reflectance
    }))
  }
  /**
   * Gets the mineral name (filename) corresponding to a classification index
   * @param tableUrl - URL of the table service containing mineral names
   * @param pixelValue - Index value from the EMIT l2b lookup table
   * @param groupId - Group identifier (1 or 2)
   * @returns Mineral filename/name or null if not found
   * Filename: group.1um/organic_green_plastic_tarp_1um
   * Name: Plastic_Tarp GDS339 Green W1R1Fa
   * Record: 6858
   * Filename in spectral signature table is same as Combined_Label in diagnostic features table
   */
  getSpectralFileName = async (tableUrl: string, pixelValue: number, groupId: number) => {
    const queryParams = {
      where: `Index_ = ${pixelValue} and Group_ = ${groupId}`,
      outFields: 'Filename',
      returnDistinctValues: 'true',
      returnGeometry: 'false',
      f: 'json'
    }
    const queryResponse = await fetch(`${tableUrl}/query?${new URLSearchParams(queryParams)}`)
    const queryData = await queryResponse.json()
    if (!queryData.features || queryData.features.length === 0) {
      return null
    }
    return queryData.features.map((record) => (record.attributes.Filename))[0]
  }
  /**
   * Retrieves diagnostic absorption features for a specific mineral from Tetracorder 
   * These features are used for continuum removal analysis to highlight
   * characteristic absorption features in the spectrum
   * @param tableUrl - URL of the table service containing diagnostic features
   * @param mineralName - Name of the mineral to look up
   * @param group - Group identifier string ('group 1' or 'group 2')
   * @returns Array of diagnostic features with wavelength ranges and types
   */
  getDiagnosticFeatures = async (tableUrl: string, mineralName: string, group: string) => {
    const queryParams = {
      where: `Combined_Label = '${mineralName}' and Group_ = '${group}'`,
      outFields: 'Feature,Type,Values_',
      orderBy: 'OBJECTID',
      returnGeometry: 'false',
      f: 'json'
    }
    const response = await fetch(`${tableUrl}/query?${new URLSearchParams(queryParams)}`)
    const data = await response.json()
    if (!data.features || data.features.length === 0) return null
    const features = data.features.map((feature) => {
      const attrs = feature.attributes
      return {
        // Convert comma-separated wavelength values to array and ensure they are numbers
        wavelength_range: attrs.Values_.split(',').map(val => parseFloat(val.trim())),
        feature_type: attrs.Type,
        group: group,
        featureID: attrs.Feature
      }
    })
    return features
  }

  /**
   * Formats wavelength range display for diagnostic features
   * DCw features show the core absorption range (w2-w7), others show w2-w3
   * @param feature - Feature object with wavelength_range and feature_type
   * @returns Formatted wavelength range string
   */
  formatWavelengthRange = (feature) => {
    if (!feature.wavelength_range || feature.wavelength_range.length === 0) {
      return 'N/A'
    }

    if (feature.feature_type === 'DCw' && feature.wavelength_range.length === 8) {
      // For DCw: show all 8 wavelengths w1-w8
      return `${parseFloat(feature.wavelength_range[0]).toFixed(3)}, ${parseFloat(feature.wavelength_range[1]).toFixed(3)}, ${parseFloat(feature.wavelength_range[2]).toFixed(3)}, ${parseFloat(feature.wavelength_range[3]).toFixed(3)}, ${parseFloat(feature.wavelength_range[4]).toFixed(3)}, ${parseFloat(feature.wavelength_range[5]).toFixed(3)}, ${parseFloat(feature.wavelength_range[6]).toFixed(3)}, ${parseFloat(feature.wavelength_range[7]).toFixed(3)} μm`
    } else if (feature.wavelength_range.length >= 4) {
      // For standard features: show all 4 wavelengths w1-w4
      return `${parseFloat(feature.wavelength_range[0]).toFixed(3)}, ${parseFloat(feature.wavelength_range[1]).toFixed(3)}, ${parseFloat(feature.wavelength_range[2]).toFixed(3)}, ${parseFloat(feature.wavelength_range[3]).toFixed(3)} μm`
    } else if (feature.wavelength_range.length >= 2) {
      // Fallback for features with only 2 wavelengths
      return `${parseFloat(feature.wavelength_range[0]).toFixed(3)}, ${parseFloat(feature.wavelength_range[1]).toFixed(3)} μm`
    } else {
      // Single wavelength
      return `${parseFloat(feature.wavelength_range[0]).toFixed(3)} μm`
    }
  }

  /**
   * Finds wavelength indices that define the continuum for absorption feature analysis
   * Used in continuum removal to identify the "shoulders" of absorption features
   * @param wavelengths - Array of wavelength values
   * @param feature - Array of wavelength values defining the feature bounds (4 for most features, 8 for DCw)
   * @param featureType - Type of feature (DCw features have 8 wavelengths, others have 4)
   * @returns Object containing left and right indices for continuum calculation
   */
  getContinuumIdx = (wavelengths, feature, featureType = '', validWavelengths = null) => {
    let leftStart, leftEnd, rightStart, rightEnd

    if (featureType === 'DCw' && feature.length === 8) {
      // For DCw features with 8 wavelengths:
      // w1-w2: left shoulder range
      // w2-w7: core absorption feature range (w7 = feature[6])
      // w7-w8: right shoulder range
      leftStart = feature[0] // w1
      leftEnd = feature[1] // w2
      rightStart = feature[6] // w7
      rightEnd = feature[7] // w8
    } else {
      // For standard features with 4 wavelengths:
      // w1-w2: left shoulder range
      // w2-w3: core absorption feature range
      // w3-w4: right shoulder range
      leftStart = feature[0] // w1
      leftEnd = feature[1] // w2
      rightStart = feature[2] // w3
      rightEnd = feature[3] // w4
    }

    // Get indices where wavelengths are within the feature bounds AND have valid data
    let leftInds = wavelengths
      .map((w, i) => {
        const inRange = w >= leftStart && w <= leftEnd
        const hasValidData = !validWavelengths || validWavelengths[i]
        return (inRange && hasValidData) ? i : -1
      })
      .filter(i => i !== -1)

    let rightInds = wavelengths
      .map((w, i) => {
        const inRange = w >= rightStart && w <= rightEnd
        const hasValidData = !validWavelengths || validWavelengths[i]
        return (inRange && hasValidData) ? i : -1
      })
      .filter(i => i !== -1)

    // If indices are found, return them
    if (leftInds.length > 0 && rightInds.length > 0) {
      return { leftInds, rightInds }
    }

    // Handle missing indices by selecting the closest VALID values
    const closestValidIndex = (target) => {
      const validCandidates = wavelengths
        .map((w, i) => {
          const hasValidData = !validWavelengths || validWavelengths[i]
          return hasValidData ? { diff: Math.abs(w - target), index: i } : null
        })
        .filter(candidate => candidate !== null)

      if (validCandidates.length === 0) {
        console.warn(`No valid wavelengths found near target ${target}μm`)
        return null
      }

      return validCandidates.reduce((a, b) => (a.diff < b.diff ? a : b)).index
    }

    if (leftInds.length === 0) {
      const closestLeft = closestValidIndex(leftEnd)
      if (closestLeft !== null) {
        leftInds = [closestLeft]
      }
    }
    if (rightInds.length === 0) {
      const closestRight = closestValidIndex(rightStart)
      if (closestRight !== null) {
        rightInds = [closestRight]
      }
    }

    // Final check: ensure we have valid indices for both shoulders
    if (leftInds.length === 0 || rightInds.length === 0) {
      console.warn('Cannot find valid continuum shoulders for feature:', feature)
      return null // Return null to indicate failure
    }

    return { leftInds, rightInds }
  }
  /**
   * Simple linear interpolation between two points
   * @param x - Array of x-coordinates (must have exactly 2 points)
   * @param y - Array of y-coordinates (must have exactly 2 points)
   * @param targetX - X-coordinate to interpolate to
   * @returns Interpolated y-value
   */
  linearInterpolate = (x, y, targetX) => {
    if (x.length !== 2 || y.length !== 2) {
      throw new Error('Interpolation requires exactly two points.')
    }
    const slope = (y[1] - y[0]) / (x[1] - x[0]);
    return y[0] + slope * (targetX - x[0]);
  };
  /**
   * Performs continuum removal on spectral data
   * Continuum removal highlights absorption features by removing the overall
   * spectral slope and emphasizing narrow absorption bands
   * @param wavelengths - Array of wavelength values
   * @param reflectance - Array of reflectance values
   * @param continuumIdx - Indices defining the continuum endpoints
   * @param validWavelengths - Boolean array indicating valid data points
   * @param referenceWavelengths - Optional reference wavelengths to use for consistent continuum (for library matching to image)
   * @returns Object containing absorption depths and feature indices
   */
  contRem = (wavelengths, reflectance, continuumIdx, validWavelengths, referenceWavelengths = null) => {
    // Handle case where getContinuumIdx failed to find valid shoulders
    if (!continuumIdx || !continuumIdx.leftInds || !continuumIdx.rightInds) {
      console.warn('Invalid continuum indices provided to contRem');
      return { depths: [], featureInds: [] };
    }

    const { leftInds, rightInds } = continuumIdx;

    // Verify that the shoulder indices correspond to valid data points
    const validLeftInds = leftInds.filter(idx =>
      idx >= 0 && idx < reflectance.length &&
      reflectance[idx] !== -9999.0 && reflectance[idx] !== -0.01 &&
      !isNaN(reflectance[idx])
    );

    const validRightInds = rightInds.filter(idx =>
      idx >= 0 && idx < reflectance.length &&
      reflectance[idx] !== -9999.0 && reflectance[idx] !== -0.01 &&
      !isNaN(reflectance[idx])
    );

    if (validLeftInds.length === 0 || validRightInds.length === 0) {
      console.warn('No valid data at continuum shoulder positions');
      return { depths: [], featureInds: [] };
    }

    let leftX, rightX;

    if (referenceWavelengths) {
      // Use reference wavelengths (from image spectra) for consistent continuum comparison
      leftX = referenceWavelengths.leftX;
      rightX = referenceWavelengths.rightX;
      const leftXStr = typeof leftX === 'number' ? leftX.toFixed(3) : 'invalid';
      const rightXStr = typeof rightX === 'number' ? rightX.toFixed(3) : 'invalid';
      console.log(`contRem using reference wavelengths: leftX=${leftXStr}, rightX=${rightXStr}`);
    } else {
      // Calculate wavelengths from this spectrum (typically for image spectra)
      leftX = wavelengths[Math.round(validLeftInds.reduce((a, b) => a + b, 0) / validLeftInds.length)];
      rightX = wavelengths[Math.round(validRightInds.reduce((a, b) => a + b, 0) / validRightInds.length)];
      const leftXStr = typeof leftX === 'number' ? leftX.toFixed(3) : 'invalid';
      const rightXStr = typeof rightX === 'number' ? rightX.toFixed(3) : 'invalid';
      console.log(`contRem calculating own wavelengths: leftX=${leftXStr}, rightX=${rightXStr}`);
    }

    // Get mean reflectance for continuum endpoints using only valid data
    const leftY = validLeftInds.reduce((sum, idx) => sum + reflectance[idx], 0) / validLeftInds.length;
    const rightY = validRightInds.reduce((sum, idx) => sum + reflectance[idx], 0) / validRightInds.length;

    // Ensure we have valid continuum endpoints
    if (isNaN(leftY) || isNaN(rightY) || leftY <= 0 || rightY <= 0) {
      console.warn('Invalid continuum endpoint values:', { leftY, rightY });
      return { depths: [], featureInds: [] };
    }

    // Select indices within the feature range that have valid data
    const featureInds = validWavelengths
      .map((valid, i) => (valid && i >= leftInds[0] && i <= rightInds[rightInds.length - 1] ? i : -1))
      .filter(i => i !== -1);

    if (featureInds.length === 0) {
      console.warn('No valid data points found within feature range');
      return { depths: [], featureInds: [] };
    }

    // Compute the straight-line continuum using interpolation
    const continuum = featureInds.map(i => this.linearInterpolate([leftX, rightX], [leftY, rightY], wavelengths[i]));

    // Calculate absorption depths (1 - reflectance/continuum)
    const depths = featureInds.map((i, idx) => {
      if (continuum[idx] === 0 || continuum[idx] <= 0) {
        console.warn(`Invalid continuum value at index ${i}: ${continuum[idx]}`);
        return 0;
      }
      return 1 - reflectance[i] / continuum[idx];
    });

    return { depths, featureInds };
  };
  /**
   * Creates the spectral plot data combining observed hyperspectral data with reference library spectra
   * This function processes all the spectral data and generates the plot traces for visualization
   * Creates two main types of plots:
   * 1. Original reflectance spectra (top subplot)
   * 2. Continuum-removed spectra highlighting absorption features (bottom subplot)
   */
  plotSpectralData = () => {
    const {
      hyperspectralValues,
      group1SpectralData, group2SpectralData,
      group1Mineral, group2Mineral, plotlyLoaded,
      group1Features, group2Features
    } = this.state
    // Get NASA EMIT wavelengths from config.json in micrometers and ensure they are numbers
    const rawImageWavelengths = (widgetConfig as any).ImageWavelength
    const imageWavelengths = rawImageWavelengths.map(w => typeof w === 'string' ? parseFloat(w) : w)

    console.log('ImageWavelength types check:', {
      rawSample: rawImageWavelengths.slice(0, 3),
      parsedSample: imageWavelengths.slice(0, 3),
      rawTypes: rawImageWavelengths.slice(0, 3).map(w => typeof w),
      parsedTypes: imageWavelengths.slice(0, 3).map(w => typeof w)
    })
    // Filter out invalid reflectance values (only remove NoData values, -9999.0, and -0.01) allowing other negative values
    const validReflectanceIndices = hyperspectralValues.map(val => val !== -9999.0 && val !== -0.01 && !isNaN(val))
    const filteredImageWavelengths = imageWavelengths.filter((_, i) => validReflectanceIndices[i]);
    const filteredImageReflectance = hyperspectralValues.filter((_, i) => validReflectanceIndices[i]);
    // Extract wavelength and reflectance data from USGS library spectra
    // const libraryWavelengthsG1 = group1SpectralData ? group1SpectralData.map(d => d.wavelength) : [];
    // const libReflectanceG1 = group1SpectralData ? group1SpectralData.map(d => d.reflectance) : [];
    // const libraryWavelengthsG2 = group2SpectralData ? group2SpectralData.map(d => d.wavelength) : [];
    // const libReflectanceG2 = group2SpectralData ? group2SpectralData.map(d => d.reflectance) : [];

    // Sort the spectral data by wavelength to ensure consistent plotting

    const sortedGroup1SpectralData = group1SpectralData
      ? [...group1SpectralData].sort((a, b) => Number(a.wavelength) - Number(b.wavelength))
      : [];
    const libraryWavelengthsG1 = sortedGroup1SpectralData.map(d => Number(d.wavelength));
    const libReflectanceG1 = sortedGroup1SpectralData.map(d => Number(d.reflectance));

    const sortedGroup2SpectralData = group2SpectralData
      ? [...group2SpectralData].sort((a, b) => Number(a.wavelength) - Number(b.wavelength))
      : [];
    const libraryWavelengthsG2 = sortedGroup2SpectralData.map(d => Number(d.wavelength));
    const libReflectanceG2 = sortedGroup2SpectralData.map(d => Number(d.reflectance));

    // Create validity masks for continuum removal analysis
    const validWavelengthsImage = hyperspectralValues.map(val => val !== -9999.0 && val !== -0.01 && !isNaN(val))
    const validWavelengthsLibG1 = libReflectanceG1.map(val => !isNaN(val));
    const validWavelengthsLibG2 = libReflectanceG2.map(val => !isNaN(val));
    // const features = [
    //   { wavelength_range: [0.4149, 0.4483, 0.5922, 0.6247], feature_type: 'DLw', group: 'group 1', featureID: 'f1a' },
    //   { wavelength_range: [0.773, 0.8036, 1.2757, 1.3101], feature_type: 'DLw', group: 'group 1', featureID: 'f2a' },
    //   { wavelength_range: [2.155, 2.185, 2.255, 2.285], feature_type: 'DLw', group: 'group 2', featureID: 'f1a' },
    //   { wavelength_range: [2.255, 2.285, 2.375, 2.405], feature_type: 'DLw', group: 'group 2', featureID: 'f2a' },
    // ];
    // Combine all diagnostic features from both groups for analysis
    const features = [
      ...(group1Features || []),
      ...(group2Features || [])
    ];
    // Create the main spectral plot traces for the top subplot
    // These show the original reflectance spectra without processing
    const traces = [
      // NASA EMIT hyperspectral image data (observed spectrum at clicked location)
      {
        x: filteredImageWavelengths,
        y: filteredImageReflectance,
        mode: 'markers',
        name: 'Image',
        marker: { color: 'black', size: 3 },
        xaxis: 'x',
        yaxis: 'y'
      },
      // Group 1 USGS reference library spectrum (if available)
      ...(group1SpectralData ? [{
        x: libraryWavelengthsG1,
        y: libReflectanceG1,
        mode: 'lines+markers',
        name: 'Group 1 Library',
        marker: { color: 'blue', size: 3 },
        xaxis: 'x',
        yaxis: 'y'
      }] : []),
      // Group 2 USGS reference library spectrum (if available)
      ...(group2SpectralData ? [{
        x: libraryWavelengthsG2,
        y: libReflectanceG2,
        mode: 'lines+markers',
        name: 'Group 2 Library',
        marker: { color: 'green', size: 3 },
        xaxis: 'x',
        yaxis: 'y'
      }] : [])
    ];
    // Add continuum removal traces for diagnostic absorption features
    // Continuum removal highlights narrow absorption features by removing the broad spectral slope
    features.forEach((feature) => {
      // Only process specific feature types for continuum removal analysis
      // MLw, DLw, OLw, WLw, DCw
      // D = Diagnostic feature (must be present)
      // M = Must have diagnostic unconditionally
      // O = Optionally present feature
      // W = Weak feature
      if (feature.feature_type === 'DLw' || feature.feature_type === 'MLw' || feature.feature_type === 'OLw' || feature.feature_type === 'WLw' || feature.feature_type === 'DCw') {
        // Step 1: Process the hyperspectral image data for this absorption feature first
        const continuumIdxImage = this.getContinuumIdx(imageWavelengths, feature.wavelength_range, feature.feature_type, validWavelengthsImage);

        // Skip processing if no valid continuum can be established
        if (!continuumIdxImage) {
          console.warn(`Skipping feature ${feature.featureID} ${feature.feature_type} - no valid continuum shoulders found in image data`);
          return; // Skip this feature
        }

        // Extract the actual wavelengths used for image continuum BEFORE processing (for library consistency)
        let imageReferenceWavelengths = null
        if (continuumIdxImage.leftInds && continuumIdxImage.rightInds) {
          const validLeftInds = continuumIdxImage.leftInds.filter(idx =>
            idx >= 0 && idx < hyperspectralValues.length &&
            hyperspectralValues[idx] !== -9999.0 && hyperspectralValues[idx] !== -0.01 &&
            !isNaN(hyperspectralValues[idx])
          )
          const validRightInds = continuumIdxImage.rightInds.filter(idx =>
            idx >= 0 && idx < hyperspectralValues.length &&
            hyperspectralValues[idx] !== -9999.0 && hyperspectralValues[idx] !== -0.01 &&
            !isNaN(hyperspectralValues[idx])
          )

          if (validLeftInds.length > 0 && validRightInds.length > 0) {
            const leftIdx = Math.round(validLeftInds.reduce((a, b) => a + b, 0) / validLeftInds.length)
            const rightIdx = Math.round(validRightInds.reduce((a, b) => a + b, 0) / validRightInds.length)

            // Ensure indices are within valid range
            if (leftIdx >= 0 && leftIdx < imageWavelengths.length && rightIdx >= 0 && rightIdx < imageWavelengths.length) {
              const leftX = imageWavelengths[leftIdx]
              const rightX = imageWavelengths[rightIdx]

              // Validate that we got valid wavelength values and they are actually numbers
              if (leftX !== undefined && rightX !== undefined &&
                typeof leftX === 'number' && typeof rightX === 'number' &&
                !isNaN(leftX) && !isNaN(rightX)) {
                imageReferenceWavelengths = { leftX, rightX }
                console.log(`Image reference wavelengths for ${feature.featureID}: leftX=${leftX.toFixed(3)}, rightX=${rightX.toFixed(3)}`)
              } else {
                console.warn(`Invalid wavelength values for ${feature.featureID}: leftIdx=${leftIdx}, rightIdx=${rightIdx}, leftX=${leftX} (type: ${typeof leftX}), rightX=${rightX} (type: ${typeof rightX})`)
              }
            } else {
              console.warn(`Invalid indices for ${feature.featureID}: leftIdx=${leftIdx}, rightIdx=${rightIdx}, imageWavelengths.length=${imageWavelengths.length}`)
            }
          }
        }

        const { depths: imageCont, featureInds: wlIndsImage } = this.contRem(
          imageWavelengths, hyperspectralValues, continuumIdxImage, validWavelengthsImage
        );

        // Only add trace if we have valid continuum removal results
        if (imageCont.length > 0 && wlIndsImage.length > 0) {
          // Add continuum-removed image spectrum trace (bottom subplot)
          traces.push({
            x: wlIndsImage.map(i => imageWavelengths[i]),
            y: imageCont.map(val => -val), // Negative to show absorption as positive peaks
            mode: 'lines+markers',
            name: `${feature.group} ${feature.featureID} ${feature.feature_type} (image cont. rem.)`,
            marker: { color: 'black', size: 3 },
            xaxis: 'x2', // Bottom subplot x-axis (shared with top via matches: 'x')
            yaxis: 'y2', // Bottom subplot
          });
        }

        // Step 2: Process Group 1 library data using image reference wavelengths for consistency (if available)
        if (group1SpectralData && feature.group === 'group 1') {
          const continuumIdxLibG1 = this.getContinuumIdx(libraryWavelengthsG1, feature.wavelength_range, feature.feature_type, validWavelengthsLibG1);

          if (continuumIdxLibG1) {
            // Debug log to see if reference wavelengths are being passed
            if (imageReferenceWavelengths) {
              const leftX = typeof imageReferenceWavelengths.leftX === 'number' ? imageReferenceWavelengths.leftX.toFixed(3) : 'invalid';
              const rightX = typeof imageReferenceWavelengths.rightX === 'number' ? imageReferenceWavelengths.rightX.toFixed(3) : 'invalid';
              console.log(`Group 1 library using image reference wavelengths for ${feature.featureID}: leftX=${leftX}, rightX=${rightX}`);
            } else {
              console.log(`Group 1 library calculating own wavelengths for ${feature.featureID} (no image reference available)`);
            }

            // Use image reference wavelengths if available, otherwise let library calculate its own
            const { depths: libContG1, featureInds: wlIndsLibG1 } = this.contRem(
              libraryWavelengthsG1, libReflectanceG1, continuumIdxLibG1, validWavelengthsLibG1, imageReferenceWavelengths
            );

            if (libContG1.length > 0 && wlIndsLibG1.length > 0) {
              traces.push({
                x: wlIndsLibG1.map(i => libraryWavelengthsG1[i]),
                y: libContG1.map(val => -val),
                mode: 'lines+markers',
                name: `${feature.group} ${feature.featureID} ${feature.feature_type} (library cont. rem.)`,
                marker: { color: 'blue', size: 3 },
                xaxis: 'x2', // Bottom subplot x-axis (shared with top via matches: 'x')
                yaxis: 'y2'
              });
            }
          }
        }

        // Step 3: Process Group 2 library data using image reference wavelengths for consistency (if available)
        if (group2SpectralData && feature.group === 'group 2') {
          const continuumIdxLibG2 = this.getContinuumIdx(libraryWavelengthsG2, feature.wavelength_range, feature.feature_type, validWavelengthsLibG2);

          if (continuumIdxLibG2) {
            // Debug log to see if reference wavelengths are being passed
            if (imageReferenceWavelengths) {
              const leftX = typeof imageReferenceWavelengths.leftX === 'number' ? imageReferenceWavelengths.leftX.toFixed(3) : 'invalid';
              const rightX = typeof imageReferenceWavelengths.rightX === 'number' ? imageReferenceWavelengths.rightX.toFixed(3) : 'invalid';
              console.log(`Group 2 library using image reference wavelengths for ${feature.featureID}: leftX=${leftX}, rightX=${rightX}`);
            } else {
              console.log(`Group 2 library calculating own wavelengths for ${feature.featureID} (no image reference available)`);
            }

            // Use image reference wavelengths if available, otherwise let library calculate its own
            const { depths: libContG2, featureInds: wlIndsLibG2 } = this.contRem(
              libraryWavelengthsG2, libReflectanceG2, continuumIdxLibG2, validWavelengthsLibG2, imageReferenceWavelengths
            );

            if (libContG2.length > 0 && wlIndsLibG2.length > 0) {
              traces.push({
                x: wlIndsLibG2.map(i => libraryWavelengthsG2[i]),
                y: libContG2.map(val => -val),
                mode: 'lines+markers',
                name: `${feature.group} ${feature.featureID} ${feature.feature_type} (library cont. rem.)`,
                marker: { color: 'green', size: 3 },
                xaxis: 'x2', // Bottom subplot x-axis (shared with top via matches: 'x')
                yaxis: 'y2'
              });
            }
          }
        }
      }
    });
    // traces.push({
    //   x: ['Calcite', 'Chlorite','Dolomite','Goethite','Gypsum','Hematite','Illite+Muscovite','Kaolinite','Montmorillonite','Vermiculite'],
    //   y: [0.29, 0.00, 0.00, 0.03, 0.00, 0.01, 0.00, 0.00, 0.00, 0.00],
    //   type: 'bar',
    //   marker: { color: '#1f77b4' },
    //   name: "Abundance Values",
    //   xaxis: 'x2',
    //   yaxis: 'y3',
    // });
    // Store the plot data in component state for rendering
    console.log('Setting plotData with', traces.length, 'traces')
    this.setState({
      plotData: traces,
      originalPlotData: JSON.parse(JSON.stringify(traces)), // Deep copy for original data
      isNormalized: false // Reset normalization state for new data
    })
  }
  /**
   * Component lifecycle: Set up resize observer when component mounts
   */
  componentDidMount() {
    if (this.plotRef.current) {
      // Set initial dimensions without ResizeObserver first
      const rect = this.plotRef.current.getBoundingClientRect()
      console.log('Initial container dimensions:', rect)
      this.setState({
        containerDimensions: { width: rect.width, height: rect.height }
      })
      // Set up resize observer with more conservative approach
      // Only observe container resize, not plot-induced changes
      this.resizeObserver = new ResizeObserver((entries) => {
        if (this.resizeTimeout) {
          clearTimeout(this.resizeTimeout)
        }
        this.resizeTimeout = setTimeout(() => {
          for (const entry of entries) {
            const { width, height } = entry.contentRect
            const currentDimensions = this.state.containerDimensions
            console.log('ResizeObserver triggered:', { width, height }, 'Current:', currentDimensions)
            // More stringent conditions to prevent feedback loop
            // 1. Significant size change (>15px)
            // 2. Not during loading state
            // 3. Either no plot data yet, or substantial change
            const significantChange = Math.abs(width - currentDimensions.width) > 15 ||
              Math.abs(height - currentDimensions.height) > 15
            if (significantChange && !this.state.loading) {
              console.log('Updating container dimensions due to significant resize')
              this.setState({
                containerDimensions: { width, height }
              })
            } else {
              console.log('Resize ignored - not significant enough or conditions not met')
            }
          }
        }, 250) // Longer debounce delay
      })
      // Delay observer setup to avoid initial render conflicts
      setTimeout(() => {
        if (this.plotRef.current && this.resizeObserver) {
          this.resizeObserver.observe(this.plotRef.current)
        }
      }, 500)
    }
  }
  /**
   * Component lifecycle: Clean up resize observer when component unmounts
   */
  componentWillUnmount() {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect()
    }
    if (this.resizeTimeout) {
      clearTimeout(this.resizeTimeout)
    }
  }

  /**
   * Downloads the plot as an interactive HTML file with full analysis report
   * including normalize traces functionality
   */
  downloadAsHTML = () => {
    const {
      plotData,
      abundanceValues,
      clickedCoordinates,
      group1Mineral,
      group2Mineral,
      group1Features,
      group2Features,
      sceneConsistencyMessage,
      isNormalized,
      originalPlotData
    } = this.state

    if (!plotData || plotData.length === 0) {
      alert('No plot data available for export!')
      return
    }

    try {
      // Get the current layout configuration
      const wavelengths = (widgetConfig as any).ImageWavelength.slice(1).map(w => parseFloat(w))
      const minWavelength = Math.min(...wavelengths)
      const maxWavelength = Math.max(...wavelengths)

      // Create the layout with normalize functionality built-in
      const exportLayout = {
        title: { text: 'EMIT Spectral Analysis Report', font: { size: 20, family: 'Arial, sans-serif' } },
        plot_bgcolor: 'white',
        paper_bgcolor: 'white',
        showlegend: true,
        font: { size: 14, family: 'Arial, sans-serif' },
        legend: { font: { size: 12 }, orientation: 'v', y: 1, yanchor: 'top', x: 1.02 },
        height: 600,
        width: 1000,
        margin: { t: 80, b: 80, l: 80, r: 120 },
        grid: { rows: 2, columns: 1, row_width: [0.68, 0.32], subplots: [['xy'], ['x2y2']], ygap: 0.02, pattern: 'independent' },
        yaxis: {
          showline: true, linewidth: 2, linecolor: 'black', showgrid: true, gridcolor: 'lightgray',
          title: { text: 'Reflectance', font: { size: 16 } },
          ...(isNormalized ? { range: [0, 1.1] } : {})
        },
        xaxis: {
          showline: true, linewidth: 2, linecolor: 'black', showgrid: true, gridcolor: 'lightgray',
          showticklabels: false, range: [minWavelength, maxWavelength], title: ''
        },
        xaxis2: {
          showline: true, linewidth: 2, linecolor: 'black', showgrid: true, gridcolor: 'lightgray',
          matches: 'x', range: [minWavelength, maxWavelength],
          title: { text: 'Wavelength (μm)', font: { size: 16 } }
        },
        yaxis2: {
          showline: true, linewidth: 2, linecolor: 'black', showgrid: true, gridcolor: 'lightgray',
          title: { text: 'Cont. Rem. Reflectance', font: { size: 16 } },
          ...(isNormalized ? { range: [-1.1, 0.1] } : {})
        }
      }

      // Create abundance plot data if available
      const abundancePlotData = abundanceValues && abundanceValues.length > 0 ? [{
        x: abundanceValues.slice(0, 10),
        y: ['Calcite', 'Chlorite', 'Dolomite', 'Goethite', 'Gypsum', 'Hematite', 'Illite+Muscovite', 'Kaolinite', 'Montmorillonite', 'Vermiculite'],
        type: 'bar',
        orientation: 'h',
        marker: { color: '#4CAF50', line: { color: '#2E7D32', width: 1 } },
        name: 'Mineral Abundance'
      }] : []

      const abundanceLayout = {
        title: { text: 'Mineral Abundance (10 EMIT Minerals)', font: { size: 18 } },
        xaxis: { title: 'Spectral Abundance', range: [0, 0.5] },
        yaxis: { title: '', font: { size: 10 } },
        margin: { l: 120, r: 20, t: 60, b: 40 },
        height: 400,
        width: 800,
        showlegend: false
      }
      // Build the HTML content using string concatenation - Enhanced to match widget layout
      let htmlContent = '<!DOCTYPE html>' +
        '<html lang="en">' +
        '<head>' +
        '<meta charset="UTF-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
        '<title>EMIT Spectral Analysis Report</title>' +
        '<script src="https://cdn.plot.ly/plotly-2.26.0.min.js"></script>' +
        '<style>' +
        'body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Roboto", sans-serif; margin: 20px; background: #f5f3f0; line-height: 1.4; }' +
        '.container { max-width: 1400px; margin: 0 auto; background: white; padding: 20px; border-radius: 8px; box-shadow: 0 2px 10px rgba(139,69,19,0.1); }' +
        '.header { text-align: center; margin-bottom: 20px; padding: 20px; background: linear-gradient(135deg, #8B4513 0%, #A0522D 100%); color: #F5DEB3; border-radius: 8px; }' +
        '.info-panel { background: #f8f9fa; padding: 15px; border-radius: 4px; margin: 10px 0; border: 1px solid #dee2e6; font-size: 14px; }' +
        '.location-download-row { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 15px; }' +
        '.coordinates { font-weight: bold; color: #8B4513; font-size: 16px; flex: 1; }' +
        '.scene-info { background: #fdf2e9; border: 1px solid #D2691E; color: #8B4513; padding: 10px; border-radius: 4px; margin: 10px 0; font-weight: bold; }' +
        '.materials-section { margin: 15px 0; padding: 15px; background: white; border-radius: 4px; border: 1px solid #ddd; box-shadow: 0 1px 2px rgba(0,0,0,0.05); }' +
        '.materials-title { margin: 0 0 10px 0; color: #8B4513; font-size: 16px; font-weight: bold; border-bottom: 1px solid #D2691E; padding-bottom: 5px; }' +
        '.groups-container { display: flex; gap: 15px; align-items: flex-start; flex-wrap: wrap; margin-top: 10px; }' +
        '.group-info { flex: 1; min-width: 250px; padding: 12px; background: #f8f9fa; border-radius: 4px; border: 1px solid #e9ecef; }' +
        '.group-title { margin: 0 0 8px 0; color: #495057; font-size: 14px; font-weight: bold; line-height: 1.4; }' +
        '.feature-list { margin-top: 8px; }' +
        '.feature-item { margin: 3px 0; color: #495057; font-size: 12px; }' +
        '.feature-tag { display: inline-block; background: #8B4513; color: #F5DEB3; padding: 2px 6px; margin: 1px 2px; border-radius: 3px; font-size: 10px; font-weight: bold; }' +
        '.feature-id { display: inline-block; background: #D2691E; color: white; padding: 2px 6px; margin: 1px 2px; border-radius: 3px; font-size: 10px; font-weight: bold; }' +
        '.wavelength-range { color: #6c757d; font-size: 10px; margin-left: 4px; }' +
        '.wavelength-range { color: #6c757d; font-size: 11px; margin-left: 5px; }' +
        '.no-detection { color: #6c757d; font-style: italic; }' +
        '.plot-container { margin: 15px 0; text-align: center; }' +
        '.plots-layout { display: flex; flex-direction: column; gap: 15px; }' +
        '.abundance-section { display: flex; gap: 15px; }' +
        '.abundance-plot { flex: 0 0 75%; }' +
        '.about-section { flex: 0 0 23%; background: #faf8f5; border-radius: 8px; border: 1px solid #D2691E; padding: 15px; font-size: 12px; color: #5d4e37; overflow-y: auto; box-sizing: border-box; }' +
        '.about-title { margin: 0 0 10px 0; color: #8B4513; font-size: 16px; }' +
        '.about-content { line-height: 1.3; }' +
        '.about-content p { margin: 0 0 8px 0; }' +
        '.about-content a { color: #8B4513; text-decoration: none; }' +
        '.about-content a:hover { text-decoration: underline; }' +
        '.data-sources { margin: 0 0 10px 0; font-size: 11px; line-height: 1.2; }' +
        '.data-sources a { white-space: nowrap; }' +
        '</style>' +
        '</head>' +
        '<body>'

      // Header section
      htmlContent += '<div class="container">' +
        '<div class="header">' +
        '<h1>🛰️ EMIT Spectral Analysis Report</h1>' +
        '<p>NASA EMIT Hyperspectral Analysis with USGS Spectral Library Comparison</p>' +
        '</div>'

      // Info panel with location and analysis details - Enhanced to match widget layout
      htmlContent += '<div class="info-panel">' +
        '<div class="location-download-row">'

      // Location coordinates
      if (clickedCoordinates) {
        const lat = clickedCoordinates.latitude.toFixed(6)
        const lon = clickedCoordinates.longitude.toFixed(6)
        htmlContent += '<div class="coordinates">📍 Analysis Location: ' + lat + '°N, ' + lon + '°E</div>'
      }

      htmlContent += '</div>'

      // Scene consistency message
      if (sceneConsistencyMessage) {
        htmlContent += '<div class="scene-info">🛰️ ' + sceneConsistencyMessage + '</div>'
      }

      // Materials detected section - Enhanced with detailed feature information
      htmlContent += '<div class="materials-section">' +
        '<h4 class="materials-title">🔬 Materials Detected by <a href="https://github.com/PSI-edu/spectroscopy-tetracorder" target="_blank" style="color: #8B4513; text-decoration: none;">Tetracorder</a> (5_27d1)</h4>' +
        '<div class="groups-container">'

      // Group 1 info - Enhanced with wavelength ranges
      htmlContent += '<div class="group-info">' +
        '<h6 class="group-title">Group 1: ' + (group1Mineral || 'No detection') + '</h6>'

      if (group1Mineral && !this.state.group1SpectralData) {
        htmlContent += '<p style="color: #dc3545; font-size: 12px; margin: 8px 0;">⚠️ Spectra not found in library</p>'
      }

      if (group1Features && group1Features.length > 0) {
        htmlContent += '<div class="feature-list"><p style="color: #495057; font-size: 12px; margin: 5px 0;">Diagnostic Features:</p>'
        group1Features.forEach(feature => {
          const wavelengthRange = this.formatWavelengthRange(feature)
          htmlContent += '<div class="feature-item">' +
            '<span class="feature-tag">' + feature.feature_type + '</span>' +
            '<span class="feature-id">' + feature.featureID + '</span>' +
            '<span class="wavelength-range">' + wavelengthRange + '</span>' +
            '</div>'
        })
        htmlContent += '</div>'
      } else if (group1Mineral) {
        htmlContent += '<p class="no-detection" style="font-size: 12px; margin: 8px 0;">No diagnostic features found</p>'
      }
      htmlContent += '</div>'

      // Group 2 info - Enhanced with wavelength ranges
      htmlContent += '<div class="group-info">' +
        '<h6 class="group-title">Group 2: ' + (group2Mineral || 'No detection') + '</h6>'

      if (group2Mineral && !this.state.group2SpectralData) {
        htmlContent += '<p style="color: #dc3545; font-size: 12px; margin: 8px 0;">⚠️ Spectra not found in library</p>'
      }

      if (group2Features && group2Features.length > 0) {
        htmlContent += '<div class="feature-list"><p style="color: #495057; font-size: 12px; margin: 5px 0;">Diagnostic Features:</p>'
        group2Features.forEach(feature => {
          const wavelengthRange = this.formatWavelengthRange(feature)
          htmlContent += '<div class="feature-item">' +
            '<span class="feature-tag">' + feature.feature_type + '</span>' +
            '<span class="feature-id">' + feature.featureID + '</span>' +
            '<span class="wavelength-range">' + wavelengthRange + '</span>' +
            '</div>'
        })
        htmlContent += '</div>'
      } else if (group2Mineral) {
        htmlContent += '<p class="no-detection" style="font-size: 12px; margin: 8px 0;">No diagnostic features found</p>'
      }
      htmlContent += '</div>'

      htmlContent += '</div></div></div>'

      // Plots layout - Enhanced to match widget structure
      htmlContent += '<div class="plots-layout">'

      // Spectral plot container
      htmlContent += '<div class="plot-container">' +
        '<div id="spectralPlot" style="width: 100%; height: 600px;"></div>' +
        '</div>'

      // Abundance plot and About section side by side (if data available)
      if (abundanceValues && abundanceValues.length > 0) {
        htmlContent += '<div class="abundance-section">' +
          '<div class="abundance-plot">' +
          '<div id="abundancePlot" style="width: 100%; height: 400px;"></div>' +
          '</div>' +
          '<div class="about-section">' +
          '<h4 class="about-title">📊 About This Analysis</h4>' +
          '<div class="about-content">' +
          '<p style="font-size: 13px; font-weight: bold; margin: 0 0 8px 0;">Data Sources:</p>' +
          '<div class="data-sources" style="margin: 0 0 12px 0;">' +
          '<a href="https://www.earthdata.nasa.gov/data/catalog/lpcloud-emitl2arfl-001" target="_blank">NASA EMIT L2A</a>, ' +
          '<a href="https://www.earthdata.nasa.gov/data/catalog/lpcloud-emitl2bmin-001" target="_blank">L2B Mineralogy</a>, ' +
          '<a href="https://www.usgs.gov/labs/spectroscopy-lab" target="_blank">USGS Spectral Library</a>, ' +
          '<a href="https://github.com/PSI-edu/spectroscopy-tetracorder" target="_blank">Tetracorder Expert System</a>' +
          '</div>' +
          '<p style="font-size: 13px; font-weight: bold; margin: 0 0 8px 0;">Credits:</p>' +
          '<p style="font-size: 11px; margin: 0 0 10px 0;"><a href="https://github.com/emit-sds" target="_blank">EMIT-sds</a></p>' +
          '<p style="font-size: 13px; font-weight: bold; margin: 0 0 8px 0;">Contact:</p>' +
          '<p style="font-size: 11px; margin: 0 0 10px 0;"><a href="https://www.esrs.wmich.edu" target="_blank">Earth Sciences Remote Sensing Lab at Western Michigan University</a></p>' +
          '<p style="font-size: 11px; margin: 0 0 12px 0;"><a href="mailto:mustafakemal.emil@wmich.edu">Mustafa Kemal Emil</a></p>' +
          '</div>' +
          '</div>' +
          '</div>'
      } else {
        // If no abundance data, just show the credits section
        htmlContent += '<div class="info-panel">' +
          '<h3>📊 About This Analysis</h3>' +
          '<p><strong>Data Sources:</strong> ' +
          '<a href="https://www.earthdata.nasa.gov/data/catalog/lpcloud-emitl2arfl-001" target="_blank">NASA EMIT L2A</a>, ' +
          '<a href="https://www.earthdata.nasa.gov/data/catalog/lpcloud-emitl2bmin-001" target="_blank">L2B Mineralogy</a>, ' +
          '<a href="https://www.usgs.gov/labs/spectroscopy-lab" target="_blank">USGS Spectral Library</a>, ' +
          '<a href="https://github.com/PSI-edu/spectroscopy-tetracorder" target="_blank">Tetracorder Expert System</a></p>' +
          '<p><strong>Credits:</strong> <a href="https://github.com/emit-sds" target="_blank">EMIT-sds</a></p>' +
          '<p><strong>Contact:</strong> <a href="https://www.esrs.wmich.edu" target="_blank">Earth Sciences Remote Sensing Lab at Western Michigan University</a> | ' +
          '<a href="mailto:mustafakemal.emil@wmich.edu">Mustafa Kemal Emil</a></p>' +
          '</div>'
      }

      htmlContent += '</div>'

      // JavaScript for interactive functionality
      htmlContent += '<script>' +
        // Store plot data
        'const originalPlotData = ' + JSON.stringify(originalPlotData || plotData) + ';' +
        'const currentPlotData = ' + JSON.stringify(plotData) + ';' +
        'const spectralLayout = ' + JSON.stringify(exportLayout) + ';'

      if (abundanceValues && abundanceValues.length > 0) {
        htmlContent += 'const abundancePlotData = ' + JSON.stringify(abundancePlotData) + ';' +
          'const abundanceLayout = ' + JSON.stringify(abundanceLayout) + ';'
      }

      htmlContent += 'let isNormalized = ' + (isNormalized ? 'true' : 'false') + ';' +

        // Enhanced normalization function - matches widget logic exactly
        'function normalizeData(data) {' +
        '  return data.map((trace, i) => {' +
        '    try {' +
        '      if (!trace.y || trace.y.length === 0) return trace;' +
        '      const validValues = trace.y.filter(val => !isNaN(val) && isFinite(val));' +
        '      if (validValues.length === 0) return trace;' +
        '      const minY = Math.min(...validValues);' +
        '      const maxY = Math.max(...validValues);' +
        '      const range = maxY - minY;' +
        '      if (range === 0) return trace;' +
        '      const isBottomSubplot = trace.yaxis === "y2";' +
        '      const isContinuumRemoved = trace.name && trace.name.includes("cont. rem.");' +
        '      const normalizedY = trace.y.map(val => {' +
        '        if (isNaN(val) || !isFinite(val)) return val;' +
        '        const normalizedValue = (val - minY) / range;' +
        '        return (isBottomSubplot || isContinuumRemoved) ? normalizedValue - 1 : normalizedValue;' +
        '      });' +
        '      return { ...trace, y: normalizedY };' +
        '    } catch (error) {' +
        '      console.error("Error normalizing trace", i, error);' +
        '      return trace;' +
        '    }' +
        '  });' +
        '}' +

        // Toggle normalization function - integrated into Plotly toolbar
        'function toggleNormalization() {' +
        '  console.log("Toggle normalization clicked, current state:", isNormalized);' +
        '  if (isNormalized) {' +
        '    const originalLayout = { ...spectralLayout };' +
        '    delete originalLayout.yaxis.range;' +
        '    delete originalLayout.yaxis2.range;' +
        '    Plotly.react("spectralPlot", originalPlotData, originalLayout);' +
        '    isNormalized = false;' +
        '    console.log("Restored to original data");' +
        '  } else {' +
        '    const normalizedData = normalizeData(originalPlotData);' +
        '    const normalizedLayout = { ...spectralLayout };' +
        '    normalizedLayout.yaxis.range = [0, 1.1];' +
        '    normalizedLayout.yaxis2.range = [-1.1, 0.1];' +
        '    Plotly.react("spectralPlot", normalizedData, normalizedLayout);' +
        '    isNormalized = true;' +
        '    console.log("Applied normalization");' +
        '  }' +
        '}' +

        // Initialize plots with integrated normalize button
        'window.addEventListener("load", function() {' +
        '  const spectralPlotConfig = {' +
        '    displayModeBar: true,' +
        '    displaylogo: false,' +
        '    scrollZoom: true,' +
        '    modeBarButtonsToRemove: [],' +
        '    modeBarButtonsToAdd: [{' +
        '      name: isNormalized ? "Restore Original" : "Normalize Traces",' +
        '      icon: {' +
        '        width: 1792,' +
        '        height: 1792,' +
        '        path: isNormalized ?' +
        '          "M896 128q209 0 385.5 103t279.5 279.5 103 385.5-103 385.5-279.5 279.5-385.5 103-385.5-103-279.5-279.5-103-385.5 103-385.5 279.5-279.5 385.5-103zm-32 384l-320 320 160 160 320-320 160 160v-384h-320z" :' +
        '          "M896 128q209 0 385.5 103t279.5 279.5 103 385.5-103 385.5-279.5 279.5-385.5 103-385.5-103-279.5-279.5-103-385.5 103-385.5 279.5-279.5 385.5-103zm288 832h-256v256h-128v-256h-256v-128h256v-256h128v256h256v128z"' +
        '      },' +
        '      click: toggleNormalization' +
        '    }],' +
        '    toImageButtonOptions: {' +
        '      format: "png",' +
        '      filename: "spectral-analysis",' +
        '      height: 600,' +
        '      width: 1000,' +
        '      scale: 1' +
        '    }' +
        '  };' +

        '  if (isNormalized) {' +
        '    Plotly.newPlot("spectralPlot", currentPlotData, spectralLayout, spectralPlotConfig);' +
        '  } else {' +
        '    const originalLayout = { ...spectralLayout };' +
        '    delete originalLayout.yaxis.range;' +
        '    delete originalLayout.yaxis2.range;' +
        '    Plotly.newPlot("spectralPlot", currentPlotData, originalLayout, spectralPlotConfig);' +
        '  }'

      if (abundanceValues && abundanceValues.length > 0) {
        htmlContent += '  const abundancePlotConfig = { displayModeBar: true, displaylogo: false, scrollZoom: false };' +
          '  Plotly.newPlot("abundancePlot", abundancePlotData, abundanceLayout, abundancePlotConfig);'
      }

      htmlContent += '});' +
        '</script>' +
        '</div>' +
        '</body>' +
        '</html>'

      // Create and download the file
      const blob = new Blob([htmlContent], { type: 'text/html' })
      const url = URL.createObjectURL(blob)
      const filename = this.generateFilename('Spectral_Report_at', 'html')

      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)

      console.log('✅ HTML report exported successfully:', filename)
    } catch (error) {
      console.error('❌ Error exporting HTML report:', error)
      alert('Error exporting HTML report: ' + (error as Error).message)
    }
  }

  /**
   * Generates a descriptive filename including location coordinates and scene name
   * @param prefix - Base filename prefix
   * @param extension - File extension (e.g., 'html', 'png')
   * @returns Formatted filename with location and scene information
   */
  generateFilename = (prefix: string, extension: string = 'html'): string => {
    let filename = prefix
    // Add location coordinates if available
    if (this.state.clickedCoordinates) {
      const lat = this.state.clickedCoordinates.latitude.toFixed(6)
      const lon = this.state.clickedCoordinates.longitude.toFixed(6)
      filename += `_${lat}N_${lon}E`
    }
    // Add scene name if available
    if (this.state.sceneSubstring) {
      // Clean up scene name for filename (remove invalid filename characters)
      const sceneName = this.state.sceneSubstring
        .replace(/[<>:"/\\|?*]/g, '_') // Replace invalid filename characters
        .replace(/\s+/g, '_') // Replace spaces with underscores
        .substring(0, 40) // Limit length to keep filename reasonable
      filename += `_SceneID_${sceneName}`
    }
    return `${filename}.${extension}`
  }

  /**
   * Calculate dynamic font sizes and spacing for the information panel
   * based on available height and content complexity
   */
  calculateInfoPanelFontSizes(infoPanelHeight: number, baseFontSize: number) {
    const {
      clickedCoordinates,
      group1Mineral,
      group2Mineral,
      group1Features,
      group2Features,
      sceneConsistencyMessage
    } = this.state
    // Calculate content complexity score with more accurate line counting
    let totalHeight = 0
    // Base container padding and margins
    const containerPadding = 16 // Main container padding
    const sectionMargins = 12 // Margins between sections
    // Location info (always present when there's data)
    if (clickedCoordinates) {
      totalHeight += baseFontSize * 2.2
    }
    // Scene consistency message
    if (sceneConsistencyMessage) {
      totalHeight += baseFontSize * 1.8
    }
    // Materials Detected section header
    totalHeight += baseFontSize * 2.5
    // Group content (side by side, so we take the taller of the two)
    let group1Height = 0
    let group2Height = 0
    // Group 1 content
    if (group1Mineral) {
      group1Height += baseFontSize * 1.8 // Title with line break
      if (group1Features && group1Features.length > 0) {
        group1Height += baseFontSize * 1.5 // Features header
        group1Height += group1Features.length * baseFontSize * 1.3 // Feature lines
      } else {
        group1Height += baseFontSize * 1.3 // "No diagnostic features" line
      }
      group1Height += 12 // Group container padding
    }
    // Group 2 content
    if (group2Mineral) {
      group2Height += baseFontSize * 1.8 // Title with line break
      if (group2Features && group2Features.length > 0) {
        group2Height += baseFontSize * 1.5 // Features header
        group2Height += group2Features.length * baseFontSize * 1.3 // Feature lines
      } else {
        group2Height += baseFontSize * 1.3 // "No diagnostic features" line
      }
      group2Height += 12 // Group container padding
    }
    // No materials message
    if (!group1Mineral && !group2Mineral) {
      totalHeight += baseFontSize * 2.0
    } else {
      // Add the height of the taller group (since they're side by side)
      totalHeight += Math.max(group1Height, group2Height)
    }
    // Add container padding and margins
    totalHeight += containerPadding + sectionMargins * 2
    // Calculate scale factor based on available space with more aggressive scaling
    const usableHeight = infoPanelHeight - 20 // Reserve some buffer space
    const scaleFactor = usableHeight / totalHeight
    // Apply scaling with more generous limits to utilize more space
    const fontScale = Math.max(0.7, Math.min(1.5, scaleFactor))
    console.log('Info panel font calculation:', {
      infoPanelHeight,
      totalHeight,
      usableHeight,
      scaleFactor,

      fontScale,
      baseFontSize
    })
    return {
      baseFontSize: Math.max(9, Math.round(baseFontSize * fontScale)),
      locationFontSize: Math.max(11, Math.round(baseFontSize * 1.15 * fontScale)),
      sectionTitleFontSize: Math.max(10, Math.round(baseFontSize * 0.95 * fontScale)),
      groupTitleFontSize: Math.max(9, Math.round(baseFontSize * 0.9 * fontScale)),
      featureFontSize: Math.max(8, Math.round(baseFontSize * 0.8 * fontScale)),
      tagFontSize: Math.max(7, Math.round(baseFontSize * 0.75 * fontScale)),
      padding: Math.max(3, Math.round(6 * fontScale)),
      margin: Math.max(2, Math.round(4 * fontScale)),
      gap: Math.max(3, Math.round(6 * fontScale))
    }
  }

  /**
   * Extracts the Tetracorder version string from the features table URL
   * @param tableUrl - The features table URL containing the version information
   * @returns The version string (e.g., "5_27d1") or null if not found
   */
  extractTetracorderVersion = (tableUrl: string): string | null => {
    try {
      // Extract version pattern from URLs like:
      // .../tetracorder_5_27d1_features/FeatureServer/0
      // or similar patterns containing version info
      const versionMatch = tableUrl.match(/tetracorder[_-]([^_/]+(?:_[^_/]+)*)/i)
      if (versionMatch && versionMatch[1]) {
        return versionMatch[1]
      }

      // Alternative pattern: look for version-like patterns (digits_digits+letter+digits)
      const altVersionMatch = tableUrl.match(/(\d+_\d+[a-z]\d+)/i)
      if (altVersionMatch && altVersionMatch[1]) {
        return altVersionMatch[1]
      }

      return null
    } catch (error) {
      console.warn('Error extracting Tetracorder version from URL:', error)
      return null
    }
  }

  /**
   * Toggles between normalized and original traces using state-based approach
   * This method works with bundled environments where Plotly is not globally accessible
   */
  normalizeTraces = (): void => {
    console.log('🚀 Starting state-based normalization toggle...')
    console.log('📊 Current plotData:', this.state.plotData.map((trace, i) => ({
      index: i,
      name: trace.name,
      yaxis: trace.yaxis,
      dataLength: trace.y ? trace.y.length : 0
    })))

    if (!this.state.plotData || this.state.plotData.length === 0) {
      console.error('❌ No plot data available for normalization!')
      alert('No plot data available for normalization!')
      return
    }

    // Check if currently normalized - if so, restore original data
    if (this.state.isNormalized && this.state.originalPlotData) {
      console.log('🔄 Restoring original data...')
      this.setState({
        plotData: JSON.parse(JSON.stringify(this.state.originalPlotData)), // Deep copy to avoid mutation
        isNormalized: false
      }, () => {
        console.log('✅ Original data restored successfully!')
        // Force a re-render by updating a timestamp to ensure button updates
        this.forceUpdate()
      })
      return
    }

    // If not normalized, proceed with normalization
    try {
      // Create a deep copy of the plot data to avoid mutating state directly
      const normalizedPlotData = this.state.plotData.map((trace: any, i: number) => {
        try {
          console.log(`🔍 Processing trace ${i}: ${trace.name}`)

          const xData = trace.x ? [...trace.x] : []
          const yData = trace.y ? [...trace.y] : []

          // Enhanced debugging for Image traces
          if (trace.name && trace.name.includes('Image')) {
            console.log(`🔬 DEBUG Image trace ${i}:`, {
              name: trace.name,
              xLength: xData.length,
              yLength: yData.length,
              firstFewX: xData.slice(0, 5),
              firstFewY: yData.slice(0, 5),
              lastFewX: xData.slice(-5),
              lastFewY: yData.slice(-5),
              xDataTypes: xData.slice(0, 5).map(x => typeof x),
              yDataTypes: yData.slice(0, 5).map(y => typeof y)
            })
          }

          // Basic validation
          if (xData.length !== yData.length || xData.length === 0) {
            console.log(`⚠️ Skipping trace ${i} - invalid data lengths`)
            return trace // Return original trace if invalid
          }

          // Create wavelength-value pairs and filter out invalid data
          // Use more permissive validation for Image traces since they're already pre-filtered
          const isImageTrace = trace.name && trace.name.includes('Image')
          const validPairs: Array<{ wavelength: number, value: number, index: number }> = []

          for (let j = 0; j < xData.length; j++) {
            const rawWavelength = xData[j]
            const rawValue = yData[j]

            // Convert wavelength to number if it's a string (common for Image traces)
            let wavelength: number
            if (typeof rawWavelength === 'string') {
              // Skip header strings like 'ImageWavelength'
              if (rawWavelength === 'ImageWavelength' || isNaN(parseFloat(rawWavelength))) {
                continue
              }
              wavelength = parseFloat(rawWavelength)
            } else {
              wavelength = rawWavelength
            }

            const value = rawValue

            // Enhanced debugging for Image traces
            if (isImageTrace && j < 10) { // Debug first 10 points
              console.log(`🔬 Point ${j}:`, {
                rawWavelength,
                wavelength,
                value,
                rawWavelengthType: typeof rawWavelength,
                valueType: typeof value,
                wavelengthValid: typeof wavelength === 'number' && !isNaN(wavelength),
                valueValid: typeof value === 'number' && !isNaN(value)
              })
            }

            // More permissive validation for Image traces
            if (isImageTrace) {
              // For Image traces that are already pre-filtered in plotSpectralData,
              // only check for basic validity (not NoData values again)
              if (typeof wavelength === 'number' && !isNaN(wavelength) &&
                typeof value === 'number' && !isNaN(value)) {
                validPairs.push({ wavelength, value, index: j })
              }
            } else {
              // Strict validation for library traces
              if (typeof wavelength === 'number' && !isNaN(wavelength) && isFinite(wavelength) &&
                typeof value === 'number' && !isNaN(value) && isFinite(value)) {
                validPairs.push({ wavelength, value, index: j })
              }
            }
          }

          if (validPairs.length === 0) {
            console.log(`⚠️ Skipping trace ${i} - no valid wavelength-value pairs`)
            return trace // Return original trace if no valid data
          }

          console.log(`✅ Trace ${i} has ${validPairs.length} valid points out of ${xData.length} total`)

          // Determine subplot and trace type with enhanced debugging
          const isTopSubplot = !trace.yaxis || trace.yaxis === 'y'
          const isBottomSubplot = trace.yaxis === 'y2'
          const isContinuumRemoved = trace.name && trace.name.includes('cont. rem.')
          const isLibraryTrace = trace.name && (trace.name.includes('Library') || trace.name.includes('library'))

          console.log(`📈 Trace ${i} detailed classification:`, {
            traceName: trace.name,
            yaxis: trace.yaxis,
            isTopSubplot,
            isBottomSubplot,
            isContinuumRemoved,
            isImageTrace,
            isLibraryTrace
          })

          // Extract valid values for normalization calculations
          const validValues = validPairs.map(pair => pair.value)
          let normalizedY: number[]

          // Always normalize all traces regardless of type
          const minY = Math.min(...validValues)
          const maxY = Math.max(...validValues)
          const range = maxY - minY

          if (range > 0) {
            normalizedY = yData.map((val: number, index: number) => {
              // More flexible validation for mixed data types (handles Image traces with string wavelengths)
              const xValue = xData[index]
              let isValidX = false

              if (typeof xValue === 'number') {
                isValidX = !isNaN(xValue) && isFinite(xValue)
              } else if (typeof xValue === 'string') {
                // For Image traces with string wavelengths, check if it's a valid numeric string
                isValidX = xValue !== 'ImageWavelength' && !isNaN(parseFloat(xValue))
              }

              const isValidY = typeof val === 'number' && !isNaN(val) && isFinite(val)

              if (!isValidY || !isValidX) {
                return val // Keep invalid values as-is
              }

              // Normalize based on subplot: top subplot (0-1), bottom subplot (-1 to 0)
              const normalizedValue = (val - minY) / range // Standard 0-1 normalization

              if (isBottomSubplot || isContinuumRemoved) {
                // For continuum-removed spectra, map 0-1 to -1-0 range (absorption features as negative)
                return normalizedValue - 1
              } else {
                // For reflectance spectra, keep 0-1 range
                return normalizedValue
              }
            })

            let traceType = 'unknown'
            if (isTopSubplot && !isContinuumRemoved) {
              traceType = 'reflectance'
            } else if (isBottomSubplot || isContinuumRemoved) {
              traceType = 'continuum-removed'
            }

            console.log(`✅ Normalizing ${traceType} trace ${i} (${trace.name}): min=${minY.toFixed(4)}, max=${maxY.toFixed(4)}, wavelengths=${(validPairs[0] ? validPairs[0].wavelength.toFixed(1) : 'N/A')} - ${(validPairs[validPairs.length - 1] ? validPairs[validPairs.length - 1].wavelength.toFixed(1) : 'N/A')}nm`)
          } else {
            normalizedY = yData // No normalization if no range
            console.log(`⚠️ No range in trace ${i} (${trace.name}), skipping normalization`)
          }

          // Return the normalized trace
          return {
            ...trace,
            y: normalizedY
          }
        } catch (traceError) {
          console.error(`❌ Error processing trace ${i}:`, traceError)
          return trace // Return original trace on error
        }
      })

      // Update the state with normalized data and adjusted axis ranges
      this.setState({
        plotData: normalizedPlotData,
        // Store flag to indicate data is normalized for layout adjustments
        isNormalized: true
      }, () => {
        console.log('✅ Normalization completed successfully via state update!')
        // Force a re-render by updating to ensure button updates
        this.forceUpdate()
      })
    } catch (error) {
      console.error('❌ Critical error in normalize function:', error)
      alert('❌ Critical error during normalization: ' + (error as Error).message)
    }
  }

  /**
   * Renders the main widget UI components
   * Creates a complex interface with:
   * 1. Map integration for user interaction
   * 2. Loading and error states
   * 3. Dual spectral plots (original and continuum-removed)
   * 4. Mineral abundance bar chart
   * 5. Information display about clicked location and identified minerals
   */
  render() {
    const {
      clickedCoordinates,
      hyperspectralValues,
      group1SpectralData,
      group2SpectralData,
      loading,
      error,
      plotData,
      abundanceValues,
      sceneConsistencyMessage
    } = this.state
    // Get dynamic dimensions from state (updated by resize observer)
    const { width: containerWidth, height: containerHeight } = this.state.containerDimensions
    // Calculate responsive dimensions with simplified percentage-based height allocation
    // Total available height with minimum constraints
    const totalHeight = Math.max(400, containerHeight - 20) // Small margin for container padding
    const plotWidth = Math.max(400, Math.min(1000, containerWidth * 0.98)) // Slightly smaller width for better fit
    // Simplified height allocation: Info Panel 25%, Spectral Plot 50%, Abundance Plot 25%
    const infoPanelHeight = Math.max(80, totalHeight * 0.25) // 25% for information panel
    const spectralPlotHeight = Math.max(240, totalHeight * 0.50) // 50% for spectral plot
    const abundancePlotHeight = Math.max(120, totalHeight * 0.25) // 25% for abundance plot (increased to fit all 10 minerals)
    const fontSize = Math.max(12, Math.min(16, containerWidth * 0.03)) // Smaller but readable fonts
    const fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Roboto", sans-serif'
    const legendFontSize = Math.max(10, fontSize * 0.85)
    const titleFontSize = Math.max(14, fontSize * 1.2)
    // Calculate dynamic font sizes for the information panel based on available height and content
    const infoPanelFonts = this.calculateInfoPanelFontSizes(infoPanelHeight, fontSize)
    // Calculate wavelength range from config for consistent x-axis scaling
    const wavelengths = (widgetConfig as any).ImageWavelength.slice(1).map(w => parseFloat(w)) // Skip first element which is "ImageWavelength"
    const minWavelength = Math.min(...wavelengths)
    const maxWavelength = Math.max(...wavelengths)
    // Define the Plotly.js layout configuration for the dual-subplot spectral plot
    const layout = {
      title: { text: 'Image and Library Spectra', font: { size: titleFontSize, family: fontFamily }, x: 0.0 }, // Left-aligned title to avoid toolbar overlap
      plot_bgcolor: 'white',
      paper_bgcolor: 'white',
      showlegend: true,
      font: { size: fontSize, family: fontFamily },
      legend: { font: { size: legendFontSize, family: fontFamily }, orientation: 'v', y: 1, yanchor: 'top', x: 1.02 },
      height: spectralPlotHeight,
      width: plotWidth,
      margin: {
        t: Math.max(15, spectralPlotHeight * 0.06), // Optimized top margin for title
        b: Math.max(60, spectralPlotHeight * 0.15), // Reduced bottom margin while keeping x-axis title visible
        l: Math.max(60, plotWidth * 0.08), // Optimized left margin for y-axis title and labels
        r: Math.max(80, plotWidth * 0.12) // Reduced right margin while keeping Plotly toolbar accessible
      },
      grid: { rows: 2, columns: 1, row_width: [0.68, 0.32], subplots: [['xy'], ['x2y2']], ygap: 0.02, pattern: 'independent' },
      // Y-axis for top subplot (original reflectance values)
      yaxis: {
        showline: true,
        linewidth: 2,
        linecolor: 'black',
        showgrid: true,
        gridcolor: 'lightgray',
        gridwidth: 0.5,
        minor: { ticks: 'inside', showgrid: true, gridcolor: 'lightgray', gridwidth: 0.3 },
        tickfont: { size: fontSize * 0.9, family: fontFamily },
        zeroline: true,
        zerolinecolor: 'black',
        zerolinewidth: 1,
        mirror: true,
        // Set axis range based on normalization state
        ...(this.state.isNormalized ? { range: [0, 1.1] } : {}),
        title: {
          text: 'Reflectance',
          font: { size: Math.max(12, fontSize), family: fontFamily },
          standoff: Math.max(15, plotWidth * 0.02)
        }
      },
      // X-axis for top subplot - no title and no tick labels to avoid clutter
      xaxis: {
        showline: true,
        linewidth: 2,
        linecolor: 'black',
        showgrid: true,
        gridcolor: 'lightgray',
        gridwidth: 0.5,
        minor: { ticks: 'inside', showgrid: true, gridcolor: 'lightgray', gridwidth: 0.3 },
        tickfont: { size: fontSize * 0.9, family: fontFamily },
        showticklabels: false, // Hide tick labels on top subplot
        zeroline: true,
        zerolinecolor: 'black',
        zerolinewidth: 1,
        mirror: true,
        range: [minWavelength, maxWavelength], // Set range to image wavelength bounds
        title: '' // No title on top subplot to avoid clutter
      },
      // X-axis for bottom subplot - shared with top subplot
      xaxis2: {
        showline: true,
        linewidth: 2,
        linecolor: 'black',
        showgrid: true,
        gridcolor: 'lightgray',
        gridwidth: 0.5,
        minor: { ticks: 'inside', showgrid: true, gridcolor: 'lightgray', gridwidth: 0.3 },
        tickfont: { size: fontSize * 0.9, family: fontFamily },
        zeroline: true,
        zerolinecolor: 'black',
        zerolinewidth: 1,
        mirror: true,
        matches: 'x', // This links/shares the x-axis with the top subplot
        range: [minWavelength, maxWavelength], // Set range to image wavelength bounds
        title: {
          text: 'Wavelength (μm)',
          font: { size: Math.max(14, fontSize * 1.1), family: fontFamily },
          standoff: Math.max(10, spectralPlotHeight * 0.015) // Optimized standoff to fit within allocated space
        }
      },
      // Y-axis for bottom subplot (continuum-removed reflectance)
      yaxis2: {
        showline: true,
        linewidth: 2,
        linecolor: 'black',
        showgrid: true,
        gridcolor: 'lightgray',
        gridwidth: 0.5,
        minor: { ticks: 'inside', showgrid: true, gridcolor: 'lightgray', gridwidth: 0.3 },
        tickfont: { size: fontSize * 0.9, family: fontFamily },
        zeroline: true,
        zerolinecolor: 'black',
        zerolinewidth: 1,
        mirror: true,
        // Set axis range based on normalization state - continuum-removed uses -1 to 0 range
        ...(this.state.isNormalized ? { range: [-1.1, 0.1] } : {}),
        title: {
          text: 'Cont. Rem. Reflectance',
          font: { size: Math.max(12, fontSize), family: fontFamily },
          standoff: Math.max(15, plotWidth * 0.02)
        }
      }
    }
    return (
      <div
        className="widget-map-click-listener"
        ref={this.plotRef}
        style={{
          width: '100%',
          height: '100%',
          minHeight: '400px', // Minimum height for basic functionality
          display: 'flex',
          flexDirection: 'column',
          overflow: 'auto' // Allow scrolling if content exceeds available height
        }}
      >
        {/* Map Integration Component - connects to the Experience Builder map widget */}
        <JimuMapViewComponent
          useMapWidgetId={this.props.useMapWidgetIds?.[0]}
          onViewsCreate={(views: { [viewId: string]: JimuMapView }) => {
            // Set up map view and initialize click handlers
            this.setState({
              jimuMapView: views[keys(views)[0]]
            }, () => {
              this.onActiveViewChange()
            })
          }}
        />
        {/* Loading indicator displayed during data fetching */}
        {loading && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            background: 'linear-gradient(135deg, #3d2914 0%, #5d4e37 50%, #8B4513 100%)', // Bronze gradient
            borderRadius: '12px',
            margin: '10px',
            border: '2px solid #8B4513', // Bronze border
            boxShadow: '0 4px 12px rgba(139, 69, 19, 0.3)' // Bronze shadow
          }}>
            <div
              style={{
                width: '28px',
                height: '28px',
                marginRight: '16px',
                border: '3px solid transparent',
                borderRadius: '50%',
                background: 'conic-gradient(from 0deg, #8B4513 0%, #D2691E 25%, #CD853F 50%, #DEB887 75%, #F5DEB3 100%)', // Bronze spectrum
                animation: 'spin 1.5s linear infinite',
                position: 'relative'
              }}
              ref={(el) => {
                if (el && !document.querySelector('#spectral-spinner-style')) {
                  const style = document.createElement('style')
                  style.id = 'spectral-spinner-style'
                  style.textContent = `
                    @keyframes spin {
                      0% { transform: rotate(0deg); }
                      100% { transform: rotate(360deg); }
                    }
                    @keyframes pulse {
                      0%, 100% { opacity: 0.8; }
                      50% { opacity: 1.0; }
                    }
                  `
                  document.head.appendChild(style)
                }
              }}
            >
              <div style={{
                position: 'absolute',
                top: '3px',
                left: '3px',
                right: '3px',
                bottom: '3px',
                backgroundColor: '#5d4e37', // Dark bronze background
                borderRadius: '50%'
              }}></div>
            </div>
            <p style={{
              margin: '0',
              fontSize: '22px',
              fontWeight: 'bold',
              color: '#F5DEB3', // Light bronze text
              fontFamily: '"JetBrains Mono", "Courier New", monospace',
              textShadow: '0 2px 4px rgba(139, 69, 19, 0.4)', // Bronze shadow
              animation: 'pulse 2s ease-in-out infinite'
            }}>
              🛰️ Extracting Spectral Data...
            </p>
          </div>
        )}
        {/* Error message display for failed requests */}
        {error && (
          <div style={{
            margin: '10px',
            padding: '15px',
            backgroundColor: '#fdf2e9', // Light warm background
            border: '2px solid #D2691E', // Orange-bronze border
            borderRadius: '8px',
            color: '#8B4513', // Bronze text
            fontSize: '16px',
            fontWeight: 'bold'
          }}>
            ⚠️ Error: {error}
          </div>
        )}
        {/* Welcome instructions displayed when no data has been loaded yet */}
        {!loading && !error && !hyperspectralValues && !group1SpectralData && !group2SpectralData && (
          <div style={{
            maxWidth: '95%',
            minHeight: '600px',
            padding: '50px 60px',
            textAlign: 'center',
            background: 'linear-gradient(135deg, #f5f3f0 0%, #faf8f5 100%)', // Warm neutral background
            borderRadius: '12px',
            border: '3px dashed #8B4513', // Bronze/brown border to match header
            margin: '30px auto',
            boxShadow: '0 4px 12px rgba(139, 69, 19, 0.15)', // Bronze shadow
            boxSizing: 'border-box'
          }}>
            <h1 style={{
              color: '#8B4513', // Bronze/brown to match header
              marginBottom: '35px',
              fontSize: '42px',
              fontWeight: 'bold',
              textShadow: '2px 2px 4px rgba(139, 69, 19, 0.2)' // Bronze shadow
            }}>
              🛰️ EMIT Surface Reflectance and Mineralogy Viewer
            </h1>
            <div style={{
              fontSize: '24px',
              color: '#5d4e37', // Darker warm brown for text
              lineHeight: '1.7',
              maxWidth: '100%',
              margin: '0 auto',
              textAlign: 'left',
              padding: '0 10px', // Reduced inner padding to prevent overflow
              boxSizing: 'border-box' // Include padding in width calculation
            }}>
              <p style={{ marginBottom: '25px', fontSize: '28px', textAlign: 'center', color: '#8B4513' }}>
                <strong>🎯 How to use this tool:</strong>
              </p>
              <ul style={{ marginBottom: '30px', paddingLeft: '40px' }}> {/* Increased left padding for list */}
                <li style={{ marginBottom: '16px', fontSize: '22px' }}> {/* Increased from 18px to 22px */}
                  <strong>Click anywhere on the map </strong> to visualize data at that location
                </li>
                <li style={{ marginBottom: '16px', fontSize: '22px' }}>
                  Plot EMIT L2a reflectance with spectral signatures of detected materials from USGS spectral library
                </li>
                <li style={{ marginBottom: '16px', fontSize: '22px' }}>
                  Explore diagnostic absorption features used by the Tetracorder expert system
                </li>
                <li style={{ marginBottom: '16px', fontSize: '22px' }}>
                  View spectral abundance of 10 EMIT minerals
                </li>
                <li style={{ marginBottom: '16px', fontSize: '22px' }}>
                  Export interactive HTML reports using the download button
                </li>              </ul>
            </div>
          </div>
        )}
        {/* Main content area - only shown when spectral data is available */}
        {(hyperspectralValues || group1SpectralData || group2SpectralData) && (
          <div style={{
            width: '100%',
            backgroundColor: 'white',
            padding: '10px',
            flex: '1 1 auto', // Allow content to grow and shrink
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0 // Allow flex shrinking
          }}>
            {/* Information Panel - Shows analysis results and metadata (30% of height) */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              height: `${infoPanelHeight}px`, // Fixed height based on 30% allocation
              maxHeight: `${infoPanelHeight}px`, // Prevent overflow
              overflow: 'auto', // Enable scrolling if content exceeds allocated space
              marginBottom: `${infoPanelFonts.gap}px`, // Dynamic margin
              padding: `${infoPanelFonts.padding}px`, // Dynamic padding
              backgroundColor: '#f8f9fa',
              borderRadius: '4px',
              border: '1px solid #dee2e6',
              fontSize: infoPanelFonts.baseFontSize, // Dynamic base font size
              fontFamily: fontFamily
            }}>
              <div style={{ flex: 1 }}>
                {/* Top row with location and download button aligned horizontally */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  marginBottom: `${infoPanelFonts.margin}px`
                }}>              {/* Geographic coordinates of the clicked location - ENHANCED */}
                  <div style={{ flex: 1, marginRight: '15px' }}>
                    {clickedCoordinates && (
                      <div style={{
                        margin: `${infoPanelFonts.margin * 1.5}px 0`,
                        padding: `${infoPanelFonts.padding * 1.5}px ${infoPanelFonts.padding * 2.5}px`, background: 'linear-gradient(135deg, #f5f3f0 0%, #faf8f5 100%)', // Warm neutral background
                        borderRadius: '8px',
                        border: '2px solid #8B4513', // Bronze border
                        boxShadow: '0 4px 8px rgba(139, 69, 19, 0.15)', // Bronze shadow
                        position: 'relative',
                        overflow: 'hidden'
                      }}>
                        {/* Add a subtle accent border */}
                        <div style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          right: 0,
                          height: '3px', background: 'linear-gradient(90deg, #8B4513, #A0522D)', // Bronze gradient
                          borderRadius: '8px 8px 0 0'
                        }}></div>
                        <h5 style={{
                          margin: '0',
                          fontWeight: 'bold', color: '#8B4513', // Bronze color
                          fontSize: infoPanelFonts.locationFontSize,
                          fontFamily: fontFamily,
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px'
                        }}>
                          <span style={{ fontSize: '1.2em' }}>📍</span>
                          <span>Location: {clickedCoordinates.longitude.toFixed(6)}°E, {clickedCoordinates.latitude.toFixed(6)}°N</span>
                        </h5>
                      </div>)}
                  </div>

                  {/* Action buttons - aligned with location */}
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center', // Center align both button and text
                    gap: `${infoPanelFonts.gap}px`, // Dynamic gap
                    marginTop: `${infoPanelFonts.margin * 1.5}px` // Align with location container margin
                  }}>
                    {/* Download Report Button */}
                    <button
                      onClick={() => {
                        console.log('Button clicked, plotData:', this.state.plotData ? 'available' : 'null')
                        console.log('Loading state:', this.state.loading)
                        this.downloadAsHTML()
                      }}
                      disabled={loading || !plotData}
                      style={{
                        padding: `${infoPanelFonts.padding * 1.2}px ${infoPanelFonts.padding * 2.5}px`,
                        background: loading || !plotData
                          ? '#8B7355' // Muted bronze-brown for disabled
                          : 'linear-gradient(135deg, #6B8E23 0%, #8FBC8F 100%)', // Earth-tone green gradient
                        color: 'white',
                        border: 'none',
                        borderRadius: '6px',
                        cursor: loading || !plotData ? 'not-allowed' : 'pointer',
                        fontSize: infoPanelFonts.baseFontSize,
                        fontWeight: 'bold',
                        opacity: loading || !plotData ? 0.6 : 1,
                        whiteSpace: 'nowrap',
                        fontFamily: fontFamily,
                        transition: 'all 0.3s ease',
                        boxShadow: loading || !plotData
                          ? 'none'
                          : '0 3px 6px rgba(107, 142, 35, 0.3)', // Earth-tone green shadow
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px'
                      }}
                      title="Download complete interactive HTML report with all analysis data"
                      onMouseEnter={(e) => {
                        if (!loading && plotData) {
                          e.currentTarget.style.transform = 'translateY(-1px)'
                          e.currentTarget.style.boxShadow = '0 4px 8px rgba(107, 142, 35, 0.4)' // earth-tone shadow
                        }
                      }}
                      onMouseLeave={(e) => {
                        if (!loading && plotData) {
                          e.currentTarget.style.transform = 'translateY(0)'
                          e.currentTarget.style.boxShadow = '0 3px 6px rgba(107, 142, 35, 0.3)' // earth-tone shadow
                        }
                      }}
                    >
                      <span style={{ fontSize: '1.1em' }}>
                        {loading ? '⏳' : '📄'}
                      </span>
                      {loading ? 'Preparing...' : 'Download Report'}
                    </button>
                    <div style={{
                      fontSize: infoPanelFonts.featureFontSize, // Dynamic help text font size
                      color: '#666',
                      textAlign: 'center',
                      fontFamily: fontFamily
                    }}>
                      Interactive offline plot
                    </div>
                  </div>
                </div>
                {/* Scene consistency validation message */}
                {sceneConsistencyMessage && (
                  <div style={{
                    margin: `${infoPanelFonts.margin * 1.5}px 0`,
                    padding: infoPanelFonts.padding,
                    borderRadius: '4px',
                    backgroundColor: sceneConsistencyMessage.includes('All') ? '#d4edda' : '#f8d7da',
                    border: `1px solid ${sceneConsistencyMessage.includes('All') ? '#c3e6cb' : '#f5c6cb'}`,
                    color: sceneConsistencyMessage.includes('All') ? '#155724' : '#721c24',
                    fontWeight: 'bold',
                    fontSize: infoPanelFonts.baseFontSize, // Dynamic font size
                    fontFamily: fontFamily
                  }}>
                    🛰️ {sceneConsistencyMessage}
                  </div>)}
                {/* Materials Detected Section */}
                <div style={{
                  margin: `${infoPanelFonts.margin}px 0`, // Dynamic margin
                  padding: `${infoPanelFonts.padding * 1.5}px`, // Dynamic padding
                  backgroundColor: 'white',
                  borderRadius: '4px',
                  border: '1px solid #ddd',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
                }}>
                  <h4 style={{
                    margin: `0 0 ${infoPanelFonts.margin * 0.75}px 0`, // Dynamic bottom margin
                    color: '#8B4513', // Bronze color to match app theme
                    fontSize: infoPanelFonts.sectionTitleFontSize, // Dynamic section title font size
                    fontWeight: 'bold',
                    borderBottom: '1px solid #e9ecef',
                    paddingBottom: '1px',
                    fontFamily: fontFamily
                  }}>
                    🔬 Materials Detected by <a href="https://github.com/PSI-edu/spectroscopy-tetracorder" target="_blank" style={{ color: '#8B4513', textDecoration: 'none' }}>Tetracorder</a> (5_27d1)
                  </h4>
                  {/* Side-by-side Group Analysis Container */}
                  <div style={{
                    display: 'flex',
                    gap: `${infoPanelFonts.gap}px`,
                    alignItems: 'flex-start',
                    flexWrap: 'wrap',
                    marginTop: `${infoPanelFonts.margin * 0.5}px`
                  }}>
                    {/* Group 1 Analysis */}
                    <div style={{
                      flex: '1',
                      minWidth: '250px',
                      padding: infoPanelFonts.padding,
                      backgroundColor: '#f8f9fa',
                      borderRadius: '4px',
                      border: '1px solid #e9ecef'
                    }}>
                      <h6 style={{
                        margin: `0 0 ${infoPanelFonts.margin * 0.5}px 0`, // Dynamic bottom margin
                        color: '#495057',
                        fontSize: infoPanelFonts.groupTitleFontSize, // Dynamic group title font size
                        fontWeight: 'bold',
                        fontFamily: fontFamily,
                        lineHeight: 1.4 // Add line height for better spacing
                      }}>
                        Group 1: {this.state.group1Mineral || 'No detection'}
                        <br /> {/* Add line break after title */}
                      </h6>
                      {this.state.group1Mineral && !this.state.group1SpectralData && (
                        <p style={{
                          margin: `${infoPanelFonts.margin}px 0`,
                          color: '#dc3545',
                          fontSize: infoPanelFonts.baseFontSize,
                          fontFamily: fontFamily
                        }}>⚠️ Spectra not found in library</p>
                      )}
                      {this.state.group1Features && this.state.group1Features.length > 0 && (
                        <div style={{ marginTop: infoPanelFonts.gap }}>
                          <p style={{
                            margin: `0 0 ${infoPanelFonts.margin}px 0`,
                            fontWeight: 'bold',
                            fontSize: infoPanelFonts.featureFontSize,
                            color: '#6c757d',
                            fontFamily: fontFamily
                          }}>
                            Diagnostic Features:
                          </p>
                          <div style={{ paddingLeft: '8px' }}>
                            {this.state.group1Features.map((feature, index) => (
                              <div key={index} style={{
                                margin: `${infoPanelFonts.margin * 0.5}px 0`,
                                fontSize: infoPanelFonts.featureFontSize,
                                display: 'flex',
                                alignItems: 'center',
                                gap: infoPanelFonts.gap,
                                flexWrap: 'wrap',
                                fontFamily: fontFamily
                              }}>
                                <span style={{
                                  backgroundColor: '#8B4513', // Bronze background to match app theme
                                  color: '#F5DEB3', // Light bronze text for contrast
                                  padding: '2px 6px',
                                  borderRadius: '3px',
                                  fontWeight: 'bold',
                                  minWidth: '40px',
                                  textAlign: 'center',
                                  fontSize: infoPanelFonts.tagFontSize,
                                  fontFamily: fontFamily,
                                  margin: '1px 2px' // Add margin for spacing
                                }}>
                                  {feature.feature_type}
                                </span>
                                <span style={{
                                  backgroundColor: '#D2691E', // Orange bronze for feature IDs
                                  color: 'white', // White text for good contrast
                                  padding: '2px 6px',
                                  borderRadius: '3px',
                                  fontWeight: 'bold',
                                  minWidth: '30px',
                                  textAlign: 'center',
                                  fontSize: infoPanelFonts.tagFontSize,
                                  fontFamily: fontFamily,
                                  margin: '1px 2px' // Add margin for spacing
                                }}>
                                  {feature.featureID}
                                </span>
                                <span style={{
                                  color: '#6c757d',
                                  fontSize: infoPanelFonts.tagFontSize,
                                  fontFamily: fontFamily,
                                  flex: 1,
                                  minWidth: '60px'
                                }}>
                                  {this.formatWavelengthRange(feature)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {this.state.group1Mineral && (!this.state.group1Features || this.state.group1Features.length === 0) && (
                        <p style={{
                          margin: `${infoPanelFonts.margin}px 0`,
                          color: '#6c757d',
                          fontSize: infoPanelFonts.featureFontSize,
                          fontFamily: fontFamily
                        }}>No diagnostic feature found</p>
                      )}
                    </div>
                    {/* Group 2 Analysis */}
                    <div style={{
                      flex: '1',
                      minWidth: '250px',
                      padding: infoPanelFonts.padding,
                      backgroundColor: '#f8f9fa',
                      borderRadius: '4px',
                      border: '1px solid #e9ecef'
                    }}>
                      <h6 style={{
                        margin: `0 0 ${infoPanelFonts.margin * 0.5}px 0`, // Dynamic bottom margin
                        color: '#495057',
                        fontSize: infoPanelFonts.groupTitleFontSize, // Dynamic group title font size
                        fontWeight: 'bold',
                        fontFamily: fontFamily,
                        lineHeight: 1.4 // Add line height for better spacing
                      }}>
                        Group 2: {this.state.group2Mineral || 'No detection'}
                        <br /> {/* Add line break after title */}
                      </h6>
                      {this.state.group2Mineral && !this.state.group2SpectralData && (
                        <p style={{
                          margin: `${infoPanelFonts.margin}px 0`,
                          color: '#dc3545',
                          fontSize: infoPanelFonts.baseFontSize,
                          fontFamily: fontFamily
                        }}>⚠️ Spectra not found in library</p>
                      )}
                      {this.state.group2Features && this.state.group2Features.length > 0 && (
                        <div style={{ marginTop: infoPanelFonts.gap }}>
                          <p style={{
                            margin: `0 0 ${infoPanelFonts.margin}px 0`,
                            fontWeight: 'bold',
                            fontSize: infoPanelFonts.featureFontSize,
                            color: '#6c757d',
                            fontFamily: fontFamily
                          }}>
                            Diagnostic Features:
                          </p>
                          <div style={{ paddingLeft: '8px' }}>
                            {this.state.group2Features.map((feature, index) => (
                              <div key={index} style={{
                                margin: `${infoPanelFonts.margin * 0.5}px 0`,
                                fontSize: infoPanelFonts.featureFontSize,
                                display: 'flex',
                                alignItems: 'center',
                                gap: infoPanelFonts.gap,
                                flexWrap: 'wrap',
                                fontFamily: fontFamily
                              }}>
                                <span style={{
                                  backgroundColor: '#8B4513', // Bronze background to match app theme
                                  color: '#F5DEB3', // Light bronze text for contrast
                                  padding: '2px 6px',
                                  borderRadius: '3px',
                                  fontWeight: 'bold',
                                  minWidth: '40px',
                                  textAlign: 'center',
                                  fontSize: infoPanelFonts.tagFontSize,
                                  fontFamily: fontFamily,
                                  margin: '1px 2px' // Add margin for spacing
                                }}>
                                  {feature.feature_type}
                                </span>
                                <span style={{
                                  backgroundColor: '#D2691E', // Orange bronze for feature IDs
                                  color: 'white', // White text for good contrast
                                  padding: '2px 6px',
                                  borderRadius: '3px',
                                  fontWeight: 'bold',
                                  minWidth: '30px',
                                  textAlign: 'center',
                                  fontSize: infoPanelFonts.tagFontSize,
                                  fontFamily: fontFamily,
                                  margin: '1px 2px' // Add margin for spacing
                                }}>
                                  {feature.featureID}
                                </span>
                                <span style={{
                                  color: '#6c757d',
                                  fontSize: infoPanelFonts.tagFontSize,
                                  fontFamily: fontFamily,
                                  flex: 1,
                                  minWidth: '60px'
                                }}>
                                  {this.formatWavelengthRange(feature)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {this.state.group2Mineral && (!this.state.group2Features || this.state.group2Features.length === 0) && (
                        <p style={{
                          margin: `${infoPanelFonts.margin}px 0`,
                          color: '#6c757d',
                          fontSize: infoPanelFonts.featureFontSize,
                          fontFamily: fontFamily
                        }}>No diagnostic feature found</p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
            {/* Plots Container - Stack both plots vertically with matching dimensions */}
            <div style={{
              width: '100%',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px', // Reduced gap between plots
              flex: '1 1 auto', // Allow plots container to grow and shrink
              minHeight: 0 // Allow flex shrinking
            }}>
              {/* Spectral Plot - Shows original and continuum-removed spectra (60% of height) */}
              <div
                id="spectralPlot"
                style={{
                  width: '100%',
                  height: `${spectralPlotHeight}px`, // Fixed height based on 60% allocation
                  overflow: 'hidden',
                  border: '1px solid #e0e0e0', // Subtle border for visual separation
                  borderRadius: '4px',
                  backgroundColor: 'white',
                  flex: '0 0 auto' // Don't grow or shrink
                }}
              >
                <Plot
                  data={plotData || []}
                  layout={layout}
                  config={{
                    // Use default Plotly toolbar - the built-in download works perfectly
                    displayModeBar: true,
                    displaylogo: false,
                    scrollZoom: true,
                    // Keep standard mode bar buttons visible including hover tools
                    modeBarButtonsToRemove: [],
                    modeBarButtonsToAdd: [{
                      name: this.state.isNormalized ? 'Restore Original' : 'Normalize Traces',
                      icon: {
                        width: 1792,
                        height: 1792,
                        path: this.state.isNormalized
                          ? 'M896 128q209 0 385.5 103t279.5 279.5 103 385.5-103 385.5-279.5 279.5-385.5 103-385.5-103-279.5-279.5-103-385.5 103-385.5 279.5-279.5 385.5-103zm-32 384l-320 320 160 160 320-320 160 160v-384h-320z' // Undo icon
                          : 'M896 128q209 0 385.5 103t279.5 279.5 103 385.5-103 385.5-279.5 279.5-385.5 103-385.5-103-279.5-279.5-103-385.5 103-385.5 279.5-279.5 385.5-103zm288 832h-256v256h-128v-256h-256v-128h256v-256h128v256h256v128z' // Plus icon
                      },
                      click: () => {
                        console.log('🚀 NORMALIZE TOGGLE BUTTON CLICKED - Using state-based approach!')
                        console.log('Current normalization state:', this.state.isNormalized)

                        // Call the widget's normalize method instead of trying to access Plotly directly
                        this.normalizeTraces()
                      }
                    }],
                    toImageButtonOptions: {
                      format: 'png',
                      filename: this.generateFilename('spectral-plot', 'png'),
                      height: spectralPlotHeight,
                      width: plotWidth,
                      scale: 1
                    }
                  }}
                  style={{ width: '100%', height: '100%' }}
                  useResizeHandler={true}
                />
              </div>
              {/* Abundance Plot and About Section - Side by side (40% of height) */}
              {abundanceValues && abundanceValues.length > 0 && (() => {
                console.log('Rendering abundance plot with data:', {
                  abundanceValues,
                  length: abundanceValues.length,
                  firstFew: abundanceValues.slice(0, 5)
                })
                return true
              })() && (
                  <div style={{
                    width: '100%',
                    height: `${abundancePlotHeight}px`,
                    display: 'flex',
                    gap: '15px',
                    flex: '0 0 auto'
                  }}>
                    {/* Abundance Plot (75% width) */}
                    <div
                      id="abundancePlot"
                      style={{
                        flex: '0 0 75%',
                        height: '100%',
                        overflow: 'hidden',
                        border: '1px solid #e0e0e0',
                        borderRadius: '4px',
                        backgroundColor: 'white'
                      }}
                    >
                      <Plot
                        data={[{
                          x: abundanceValues.slice(0, 10), // Ensure we only take the first 10 values to match minerals
                          y: ['Calcite', 'Chlorite', 'Dolomite', 'Goethite', 'Gypsum', 'Hematite', 'Illite+Muscovite', 'Kaolinite', 'Montmorillonite', 'Vermiculite'], // The 10 EMIT minerals
                          type: 'bar',
                          orientation: 'h',
                          marker: {
                            color: '#8FBC8F', // Earth-tone green for abundance bars
                            line: { color: '#6B8E23', width: 1 } // Darker earth-tone green border
                          },
                          hovertemplate: '<b>%{y}</b><br>Abundance: %{x:.3f}<extra></extra>',
                          name: 'Mineral Abundance'
                        }]}
                        layout={{
                          title: {
                            text: 'Mineral Abundance (10 EMIT Minerals)',
                            font: { size: titleFontSize, family: fontFamily },
                            x: 0.0
                          },
                          xaxis: {
                            title: {
                              text: 'Spectral Abundance',
                              standoff: 20 // Add space between title and axis
                            },
                            showgrid: true,
                            gridcolor: '#f0f0f0',
                            zeroline: true,
                            showline: true,
                            linewidth: 2,
                            linecolor: 'black',
                            mirror: true,
                            range: [0, 0.5], // Fixed x-axis range from 0 to 0.5
                            font: { size: legendFontSize, family: fontFamily }
                          },
                          yaxis: {
                            title: '',
                            showgrid: false,
                            showline: true,
                            linewidth: 2,
                            linecolor: 'black',
                            mirror: true,
                            font: { size: Math.max(6, fontSize * 0.4), family: fontFamily }, // Much smaller font for y-axis labels to fit all 10 minerals
                            automargin: true, // Let Plotly automatically adjust margins
                            categoryorder: 'category ascending', // Use category order instead of total ascending
                            tickmode: 'array', // Explicit control over tick positions
                            tickvals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], // Positions for each mineral
                            ticktext: ['Calcite', 'Chlorite', 'Dolomite', 'Goethite', 'Gypsum', 'Hematite', 'Illite+Muscovite', 'Kaolinite', 'Montmorillonite', 'Vermiculite'] // Ensure all 10 mineral names are shown
                          },
                          margin: { l: 100, r: 20, t: 30, b: 50 }, // Increased bottom margin from 30 to 50 for x-axis title
                          plot_bgcolor: 'white',
                          paper_bgcolor: 'white',
                          showlegend: false,
                          height: abundancePlotHeight,
                          width: plotWidth * 0.75, // Adjust width for side-by-side layout
                          font: { size: legendFontSize, family: fontFamily }
                        }}
                        config={{
                          displayModeBar: true,
                          displaylogo: false,
                          scrollZoom: false,
                          modeBarButtonsToRemove: [] // Ensure all default tools are available
                        }}
                        style={{ width: '100%', height: '100%' }}
                        useResizeHandler={true}
                      />
                    </div>
                    {/* About This Analysis Section (25% width) */}
                    <div style={{
                      flex: '0 0 23%',
                      height: '100%',
                      padding: '20px',
                      backgroundColor: '#faf8f5', // Warm neutral background
                      borderRadius: '8px',
                      border: '1px solid #D2691E', // Bronze border
                      fontSize: '14px',
                      color: '#5d4e37', // Dark warm brown text
                      overflowY: 'auto',
                      boxSizing: 'border-box',
                      fontFamily: fontFamily
                    }}>
                      <h4 style={{ margin: '0 0 12px 0', color: '#8B4513', fontSize: '16px', fontFamily: fontFamily }}>
                        📊 About This Analysis
                      </h4>
                      <div style={{ lineHeight: '1.4' }}>
                        <p style={{ margin: '0 0 8px 0', fontSize: '15px', fontWeight: 'bold' }}>
                          Data Sources:
                        </p>
                        <div style={{ margin: '0 0 12px 0', fontSize: '13px', lineHeight: '1.3' }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
                            <a href="https://www.earthdata.nasa.gov/data/catalog/lpcloud-emitl2arfl-001" target="_blank" style={{ color: '#8B4513', textDecoration: 'none', whiteSpace: 'nowrap' }}>
                              NASA EMIT L2A
                            </a>
                            <span style={{ color: '#999' }}>,</span>
                            <a href="https://www.earthdata.nasa.gov/data/catalog/lpcloud-emitl2bmin-001" target="_blank" style={{ color: '#8B4513', textDecoration: 'none', whiteSpace: 'nowrap' }}>
                              L2B Mineralogy
                            </a>
                            <span style={{ color: '#999' }}>,</span>
                            <a href="https://www.usgs.gov/labs/spectroscopy-lab" target="_blank" style={{ color: '#8B4513', textDecoration: 'none', whiteSpace: 'nowrap' }}>
                              USGS Spectral Library
                            </a>
                            <span style={{ color: '#999' }}>,</span>
                            <a href="https://github.com/PSI-edu/spectroscopy-tetracorder" target="_blank" style={{ color: '#8B4513', textDecoration: 'none', whiteSpace: 'nowrap' }}>
                              Tetracorder Expert System
                            </a>
                          </div>
                        </div>
                        <p style={{ margin: '0 0 8px 0', fontSize: '15px', fontWeight: 'bold' }}>
                          Credits:
                        </p>
                        <p style={{ margin: '0 0 10px 0', fontSize: '13px' }}>
                          <a href="https://github.com/emit-sds" target="_blank" style={{ color: '#8B4513', textDecoration: 'none' }}>
                            EMIT-sds
                          </a>
                        </p>
                        <p style={{ margin: '0 0 8px 0', fontSize: '15px', fontWeight: 'bold' }}>
                          Contact:
                        </p>
                        <p style={{ margin: '0 0 10px 0', fontSize: '13px' }}>
                          <a href="https://www.esrs.wmich.edu" target="_blank" style={{ color: '#8B4513', textDecoration: 'none' }}>
                            Earth Sciences Remote Sensing Lab at Western Michigan University
                          </a>
                        </p>
                        <p style={{ margin: '0 0 12px 0', fontSize: '13px' }}>
                          <a href="mailto:mustafakemal.emil@wmich.edu" style={{ color: '#8B4513', textDecoration: 'none' }}>
                            Mustafa Kemal Emil
                          </a>
                        </p>
                      </div>
                    </div>
                  </div>
                )}
            </div>
          </div>
        )}
      </div>
    )
  }
}

// Configuration interface
export interface Config {
  hyperspectralUrl: string
  group1Url: string
  group2Url: string
  group1BandDepthUrl: string
  group2BandDepthUrl: string
  spectralTableUrl: string
  featuresTableUrl: string
  abundanceUrl: string
  ImageWavelength: number[]
}
export type IMConfig = ImmutableObject<Config>
